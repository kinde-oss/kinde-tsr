import { meetsStepUpRequirement, STEP_UP_CLOCK_SKEW_SECONDS } from './context';

const NOW = 1_800_000_000;

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
// Only decoded here: the callers verify tokens before asking.
const token = (claims: Record<string, unknown>) =>
  `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ sub: 'kp_user', ...claims })}.signature`;

const discovery = (body: unknown, ok = true) =>
  vi.fn(async () => (ok ? Response.json(body) : new Response('nope', { status: 500 })));

// js-utils caches discovery per domain, so each test gets its own issuer.
let issuerCount = 0;
const nextIssuer = () => `https://env${++issuerCount}.kinde.com`;

const check = (
  claims: Record<string, unknown>,
  requirement: { acr?: 'mfa' | 'phr'; maxAge?: number },
  extra: { startedAt?: number; idClaims?: Record<string, unknown> | null } = {},
) =>
  meetsStepUpRequirement({
    accessToken: token(claims),
    idToken: extra.idClaims === null ? null : token(extra.idClaims ?? claims),
    requirement,
    issuerUrl: nextIssuer(),
    startedAt: extra.startedAt,
    now: NOW,
  });

beforeEach(() => {
  vi.stubGlobal('fetch', discovery({ acr_values_supported: ['mfa', 'phr'] }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('meetsStepUpRequirement: acr', () => {
  it('accepts mfa for mfa', async () => {
    expect(await check({ acr: 'mfa' }, { acr: 'mfa' })).toBe(true);
  });

  it('accepts phr for mfa', async () => {
    expect(await check({ acr: 'phr' }, { acr: 'mfa' })).toBe(true);
  });

  it('rejects mfa for phr', async () => {
    expect(await check({ acr: 'mfa' }, { acr: 'phr' })).toBe(false);
  });

  it('rejects a single-factor sign-in', async () => {
    expect(await check({}, { acr: 'mfa' })).toBe(false);
  });

  it('does not read discovery when only acr is required', async () => {
    await check({ acr: 'mfa' }, { acr: 'mfa' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reads acr from the ID token when there is one', async () => {
    expect(await check({ acr: 'mfa' }, { acr: 'mfa' }, { idClaims: {} })).toBe(false);
    expect(await check({}, { acr: 'mfa' }, { idClaims: { acr: 'mfa' } })).toBe(true);
  });

  it('rejects an ID token from a different user than the access token', async () => {
    expect(await check({ acr: 'mfa' }, { acr: 'mfa' }, { idClaims: { acr: 'phr', sub: 'kp_other' } })).toBe(false);
  });

  it('falls back to the access token without an ID token', async () => {
    expect(await check({ acr: 'mfa' }, { acr: 'mfa' }, { idClaims: null })).toBe(true);
  });
});

describe('meetsStepUpRequirement: maxAge', () => {
  it('accepts a recent sign-in', async () => {
    expect(await check({ auth_time: NOW - 100 }, { maxAge: 300 })).toBe(true);
  });

  it('rejects a stale sign-in', async () => {
    expect(await check({ auth_time: NOW - 1000 }, { maxAge: 300 })).toBe(false);
  });

  it('rejects a missing auth_time', async () => {
    expect(await check({ acr: 'mfa' }, { maxAge: 300 })).toBe(false);
  });

  it('allows clock skew past maxAge', async () => {
    expect(await check({ auth_time: NOW - 300 - STEP_UP_CLOCK_SKEW_SECONDS }, { maxAge: 300 })).toBe(true);
    expect(await check({ auth_time: NOW - 300 - STEP_UP_CLOCK_SKEW_SECONDS - 1 }, { maxAge: 300 })).toBe(false);
  });

  it('accepts an auth_time slightly in the future, which js-utils alone rejects', async () => {
    expect(await check({ auth_time: NOW + 5 }, { maxAge: 300 })).toBe(true);
    expect(await check({ auth_time: NOW + STEP_UP_CLOCK_SKEW_SECONDS }, { maxAge: 0 })).toBe(true);
  });

  it('rejects an auth_time beyond the skew in the future', async () => {
    expect(await check({ auth_time: NOW + STEP_UP_CLOCK_SKEW_SECONDS + 1 }, { maxAge: 300 })).toBe(false);
  });

  it('needs both acr and maxAge when both are required', async () => {
    expect(await check({ acr: 'mfa', auth_time: NOW }, { acr: 'mfa', maxAge: 60 })).toBe(true);
    expect(await check({ auth_time: NOW }, { acr: 'mfa', maxAge: 60 })).toBe(false);
    expect(await check({ acr: 'mfa', auth_time: NOW - 600 }, { acr: 'mfa', maxAge: 60 })).toBe(false);
  });

  it('ignores auth_time when discovery does not advertise step-up', async () => {
    vi.stubGlobal('fetch', discovery({ issuer: 'x' }));
    expect(await check({ auth_time: NOW }, { maxAge: 300 })).toBe(false);
  });

  it('ignores auth_time when discovery fails', async () => {
    vi.stubGlobal('fetch', discovery({}, false));
    expect(await check({ auth_time: NOW }, { maxAge: 300 })).toBe(false);
  });

  it('still checks acr when discovery fails', async () => {
    vi.stubGlobal('fetch', discovery({}, false));
    expect(await check({ acr: 'mfa', auth_time: NOW }, { acr: 'mfa', maxAge: 300 })).toBe(false);
  });
});

describe('meetsStepUpRequirement: maxAge 0', () => {
  const startedAt = NOW - 120;

  it('without startedAt means within the skew of now', async () => {
    expect(await check({ auth_time: NOW - STEP_UP_CLOCK_SKEW_SECONDS }, { maxAge: 0 })).toBe(true);
    expect(await check({ auth_time: NOW - STEP_UP_CLOCK_SKEW_SECONDS - 1 }, { maxAge: 0 })).toBe(false);
  });

  it('with startedAt accepts a sign-in since the step-up started', async () => {
    expect(await check({ auth_time: startedAt + 60 }, { maxAge: 0 }, { startedAt })).toBe(true);
  });

  it('with startedAt allows the skew before the start', async () => {
    expect(await check({ auth_time: startedAt - STEP_UP_CLOCK_SKEW_SECONDS }, { maxAge: 0 }, { startedAt })).toBe(true);
  });

  it('with startedAt rejects a sign-in before the step-up started', async () => {
    expect(await check({ auth_time: startedAt - STEP_UP_CLOCK_SKEW_SECONDS - 1 }, { maxAge: 0 }, { startedAt })).toBe(
      false,
    );
  });
});

describe('meetsStepUpRequirement: input', () => {
  it('rejects an empty requirement', async () => {
    expect(await check({ acr: 'mfa', auth_time: NOW }, {})).toBe(false);
  });

  it('rejects an invalid requirement instead of throwing', async () => {
    expect(await check({ acr: 'mfa' }, { acr: 'loa2' as 'mfa' })).toBe(false);
    expect(await check({ auth_time: NOW }, { maxAge: -1 })).toBe(false);
    expect(await check({ auth_time: NOW }, { maxAge: 1.5 })).toBe(false);
  });

  it('rejects missing or undecodable tokens', async () => {
    const issuerUrl = nextIssuer();
    const requirement = { acr: 'mfa' as const };
    expect(await meetsStepUpRequirement({ requirement, issuerUrl })).toBe(false);
    expect(await meetsStepUpRequirement({ accessToken: 'garbage', idToken: 'x.y.z', requirement, issuerUrl })).toBe(
      false,
    );
  });
});
