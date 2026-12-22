import { frameworkSettings, readStepUpState, StorageKeys, storageSettings } from '@kinde/js-utils';
import { isRedirect } from '@tanstack/react-router';
import { callbackHandler } from './handlers/callback';
import { loginHandler } from './handlers/login';
import { stepUpHandler } from './handlers/step-up';
import { getServerSession } from './session';
import { getStepUpAttemptCookieName, STEP_UP_ATTEMPT_TTL_SECONDS } from './step-up-attempt';

const ISSUER = 'https://test.kinde.com';
const CLIENT_ID = 'test_client_id';
const SITE = 'https://myapp.com';
const COOKIE_DOMAIN = 'myapp.com';

type CookieOp = { name: string; value: string; options: Record<string, unknown> };

// `cookies` is what the browser sends. `responseCookies` is what the handler sets, in order.
const { cookies, responseCookies } = vi.hoisted(() => {
  Object.assign(process.env, {
    KINDE_CLIENT_SECRET: 'test_secret',
    KINDE_CLIENT_ID: 'test_client_id',
    KINDE_ISSUER_URL: 'https://test.kinde.com',
    KINDE_SITE_URL: 'https://myapp.com',
    KINDE_COOKIE_DOMAIN: 'myapp.com',
    KINDE_DEBUG_MODE: 'true',
  });
  return { cookies: {} as Record<string, string>, responseCookies: [] as CookieOp[] };
});

vi.mock('@tanstack/react-start/server', () => ({
  getCookies: () => ({ ...cookies }),
  getCookie: (key: string) => cookies[key],
  setCookie: (name: string, value: string, options: Record<string, unknown> = {}) => {
    responseCookies.push({ name, value, options });
  },
  deleteCookie: (name: string, options: Record<string, unknown> = {}) => {
    responseCookies.push({ name, value: '', options: { ...options, maxAge: 0 } });
  },
}));

// The browser stores the response's cookies, last write winning, ready for the next request.
const applyResponseCookies = () => {
  for (const { name, value, options } of responseCookies.splice(0)) {
    if (options.maxAge === 0) delete cookies[name];
    else cookies[name] = value;
  }
};

const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const generateKeyPair = () =>
  crypto.subtle.generateKey({ ...RS256, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, [
    'sign',
    'verify',
  ]);
const kindeKeys = await generateKeyPair();
const attackerKeys = await generateKeyPair();

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const nowSeconds = () => Math.floor(Date.now() / 1000);

const sign = async (claims: Record<string, unknown> = {}, key = kindeKeys.privateKey) => {
  const header = encode({ alg: 'RS256', typ: 'JWT', kid: 'kinde-key' });
  const payload = encode({
    iss: ISSUER,
    aud: [CLIENT_ID],
    azp: CLIENT_ID,
    sub: 'kp_real_user',
    iat: nowSeconds(),
    exp: nowSeconds() + 3600,
    ...claims,
  });
  const signature = await crypto.subtle.sign(RS256, key, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${Buffer.from(signature).toString('base64url')}`;
};

let discovery: Record<string, unknown>;
let tokenResponse: Record<string, unknown> | null;
const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url === `${ISSUER}/.well-known/jwks`) {
    return Response.json({
      keys: [{ ...(await crypto.subtle.exportKey('jwk', kindeKeys.publicKey)), kid: 'kinde-key', alg: 'RS256' }],
    });
  }
  if (url === `${ISSUER}/.well-known/openid-configuration`) return Response.json(discovery);
  if (url === `${ISSUER}/oauth2/token` && tokenResponse) return Response.json(tokenResponse);
  throw new Error(`unexpected fetch ${url}`);
});
vi.stubGlobal('fetch', fetchMock);

const logs = vi.hoisted(() => [] as string[]);
for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
  vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
    logs.push(args.map((arg) => (arg instanceof Error ? `${arg.message}` : String(arg))).join(' '));
  });
}

const session = getServerSession();
const prefix = storageSettings.keyPrefix;
const tokenKeys = [StorageKeys.accessToken, StorageKeys.idToken, StorageKeys.refreshToken] as const;

const storeInCookies = (key: string, value: string) => {
  for (const name of Object.keys(cookies)) if (name.startsWith(`${prefix}${key}`)) delete cookies[name];
  for (let i = 0; i * storageSettings.maxLength < value.length; i++) {
    cookies[`${prefix}${key}${i}`] = value.slice(i * storageSettings.maxLength, (i + 1) * storageSettings.maxLength);
  }
};
const chunkNames = (key: string) => Object.keys(cookies).filter((name) => name.startsWith(`${prefix}${key}`));
const readFromCookies = (key: string) => {
  let value = '';
  for (let i = 0; cookies[`${prefix}${key}${i}`] !== undefined; i++) value += cookies[`${prefix}${key}${i}`];
  return value || null;
};
const sessionTokens = () => Object.fromEntries(tokenKeys.map((key) => [key, readFromCookies(key)]));

type Outcome = { status: number; location: string | null };
const run = async (handler: typeof stepUpHandler, path: string): Promise<Outcome> => {
  try {
    const response = await handler(new Request(`${SITE}/api/auth/${path}`), session);
    return { status: response.status, location: response.headers.get('location') };
  } catch (error) {
    if (isRedirect(error)) return { status: error.status, location: error.options.href ?? null };
    throw error;
  }
};

let previous: { accessToken: string; idToken: string; refreshToken: string };
const signIn = async (claims: Record<string, unknown> = {}) => {
  previous = {
    accessToken: await sign({ org_code: 'org_123', ...claims }),
    idToken: await sign(claims),
    refreshToken: 'previous-refresh-token',
  };
  for (const key of tokenKeys) storeInCookies(key, previous[key]);
};

const startStepUp = async (query: string) => {
  const outcome = await run(stepUpHandler, `step-up?${query}`);
  const sent = [...responseCookies];
  applyResponseCookies();
  const authUrl = outcome.location?.startsWith(ISSUER) ? new URL(outcome.location) : null;
  return { ...outcome, sent, authUrl, state: authUrl?.searchParams.get('state') ?? null };
};

const issueTokens = async (claims: Record<string, unknown>, idClaims = claims) => {
  tokenResponse = {
    access_token: await sign({ org_code: 'org_123', ...claims }),
    id_token: await sign(idClaims),
    refresh_token: 'new-refresh-token',
    expires_in: 3600,
    token_type: 'bearer',
  };
  return tokenResponse as { access_token: string; id_token: string; refresh_token: string };
};

const callback = async (params: Record<string, string>) => {
  const outcome = await run(callbackHandler, `callback?${new URLSearchParams(params)}`);
  const sent = [...responseCookies];
  applyResponseCookies();
  return { ...outcome, sent };
};

const fullStepUp = async (query: string, claims: Record<string, unknown>, idClaims = claims) => {
  const started = await startStepUp(query);
  const issued = await issueTokens(claims, idClaims);
  return { started, issued, finished: await callback({ code: 'auth-code', state: started.state! }) };
};

const expectPreviousSession = () => {
  expect(sessionTokens()).toEqual(previous);
};

const attemptCookie = () => cookies[getStepUpAttemptCookieName()];

frameworkSettings.framework = 'tanstack-start-react';
frameworkSettings.frameworkVersion = 'test';
vi.useFakeTimers({ toFake: ['Date'] });

beforeEach(() => {
  for (const key of Object.keys(cookies)) delete cookies[key];
  responseCookies.length = 0;
  logs.length = 0;
  // Past js-utils' one-hour discovery cache and jose's key cache, so each test starts cold.
  vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000);
  discovery = { issuer: ISSUER, acr_values_supported: ['mfa', 'phr'] };
  tokenResponse = null;
});

describe('step-up route', () => {
  it('sends a signed-in user to Kinde with the requirement', async () => {
    await signIn();
    const { authUrl, status } = await startStepUp('acr=mfa&max_age=300&return_to=/billing?tab=1');

    expect(status).toBe(307);
    expect(authUrl?.origin + authUrl!.pathname).toBe(`${ISSUER}/oauth2/auth`);
    const params = Object.fromEntries(authUrl!.searchParams);
    expect(params).toMatchObject({
      client_id: CLIENT_ID,
      redirect_uri: `${SITE}/api/auth/callback`,
      response_type: 'code',
      scope: 'openid profile email offline',
      supports_reauth: 'true',
      acr_values: 'mfa',
      max_age: '300',
      org_code: 'org_123',
      code_challenge_method: 'S256',
    });
    expect(params).not.toHaveProperty('prompt');
    expect(readStepUpState(params.state!).returnTo).toBe('/billing?tab=1');
  });

  it('leaves the session alone and stores the attempt in an httpOnly cookie', async () => {
    await signIn();
    const { sent } = await startStepUp('acr=phr&return_to=/billing');

    const touched = sent.map((op) => op.name);
    for (const key of tokenKeys) expect(touched.some((name) => name.startsWith(`${prefix}${key}`))).toBe(false);
    expectPreviousSession();

    const attempt = sent.find((op) => op.name === getStepUpAttemptCookieName());
    expect(attempt?.options).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      domain: COOKIE_DOMAIN,
      maxAge: STEP_UP_ATTEMPT_TTL_SECONDS,
    });
    expect(JSON.parse(attempt!.value)).toEqual({
      returnTo: '/billing',
      acr: 'phr',
      auto: false,
      fallback: '/',
      startedAt: nowSeconds(),
    });
  });

  it('prefers org_code from the query', async () => {
    await signIn();
    const { authUrl } = await startStepUp('acr=mfa&org_code=org_other');
    expect(authUrl?.searchParams.get('org_code')).toBe('org_other');
  });

  it('sends maxAge 0', async () => {
    await signIn();
    const { authUrl } = await startStepUp('max_age=0');
    expect(authUrl?.searchParams.get('max_age')).toBe('0');
    expect(authUrl?.searchParams.has('prompt')).toBe(false);
  });

  it.each([
    ['an unknown acr', 'acr=loa2'],
    ['an empty acr', 'acr=&max_age=60'],
    ['a list of acr values', 'acr=mfa%20phr'],
    ['a negative max_age', 'max_age=-1'],
    ['a fractional max_age', 'max_age=1.5'],
    ['a non-numeric max_age', 'max_age=soon'],
    ['an exponent max_age', 'max_age=1e3'],
    ['an empty max_age', 'acr=mfa&max_age='],
    ['neither acr nor max_age', 'return_to=/billing'],
  ])('returns 400 for %s', async (_, query) => {
    await signIn();
    const { status, sent } = await startStepUp(query);
    expect(status).toBe(400);
    expect(sent).toEqual([]);
  });

  it.each([
    ['an external URL', 'https://evil.com/billing'],
    ['a protocol-relative URL', '//evil.com/billing'],
    ['a backslash URL', '/\\evil.com/billing'],
    ['a javascript: URL', 'javascript:alert(1)'],
  ])('returns to / instead of %s', async (_, returnTo) => {
    await signIn();
    const { state } = await startStepUp(`acr=mfa&return_to=${encodeURIComponent(returnTo)}`);
    expect(readStepUpState(state!).returnTo).toBe('/');
    expect(JSON.parse(attemptCookie()!).returnTo).toBe('/');
  });

  it('keeps only the path of a same-origin absolute return_to', async () => {
    await signIn();
    const { state } = await startStepUp(`acr=mfa&return_to=${encodeURIComponent(`${SITE}/billing?x=1#y`)}`);
    expect(readStepUpState(state!).returnTo).toBe('/billing?x=1#y');
  });

  it('redirects back with not_supported when the environment has no step-up support', async () => {
    await signIn();
    discovery = { issuer: ISSUER };
    const { status, location, sent } = await startStepUp('acr=mfa&return_to=/billing');

    expect(status).toBe(307);
    expect(location).toBe(`${SITE}/billing?step_up_error=not_supported`);
    expect(sent).toEqual([]);
    expectPreviousSession();
  });

  it('sends protect() to the fallback when the environment has no step-up support', async () => {
    await signIn();
    discovery = { issuer: ISSUER };
    const { location } = await startStepUp('acr=mfa&return_to=/billing&auto=1&fallback=/settings');
    expect(location).toBe(`${SITE}/settings?step_up_error=not_supported`);
  });

  it('returns 403 instead of looping when protect() has no step-up support and the fallback is the same page', async () => {
    await signIn();
    discovery = { issuer: ISSUER };
    const { status } = await startStepUp('acr=mfa&return_to=/billing&auto=1&fallback=/billing?tab=2');
    expect(status).toBe(403);
  });

  it('falls back to prompt=login for maxAge without step-up support, as js-utils does', async () => {
    await signIn();
    discovery = { issuer: ISSUER };
    const { authUrl } = await startStepUp('max_age=60&return_to=/billing');
    expect(authUrl?.searchParams.get('prompt')).toBe('login');
    expect(authUrl?.searchParams.has('max_age')).toBe(false);
    expect(JSON.parse(attemptCookie()!)).toMatchObject({ maxAge: 60 });
  });

  it('uses an attempt cookie name that session items can never match', () => {
    for (const key of Object.values(StorageKeys)) {
      expect(getStepUpAttemptCookieName().startsWith(`${prefix}${key}`)).toBe(false);
    }
  });
});

describe('step-up callback', () => {
  it('replaces the session and returns when the requirement is met', async () => {
    await signIn();
    const { issued, finished } = await fullStepUp('acr=mfa&return_to=/billing', { acr: 'mfa' });

    expect(finished.location).toBe(`${SITE}/billing`);
    expect(sessionTokens()).toEqual({
      accessToken: issued.access_token,
      idToken: issued.id_token,
      refreshToken: issued.refresh_token,
    });
    expect(attemptCookie()).toBeUndefined();
    expect(chunkNames(StorageKeys.state)).toEqual([]);
    expect(chunkNames(StorageKeys.codeVerifier)).toEqual([]);
  });

  it.each(['unmet_authentication_requirements', 'login_required'])(
    'keeps the session when Kinde returns %s',
    async (error) => {
      await signIn();
      const { state } = await startStepUp('acr=mfa&return_to=/billing');
      const { location } = await callback({ error, error_description: 'secret description', state: state! });

      expect(location).toBe(`${SITE}/billing?step_up_error=${error}`);
      expectPreviousSession();
      expect(attemptCookie()).toBeDefined();
      expect(location).not.toContain('secret');
      expect(logs.join('\n')).not.toContain('secret description');
      expect(logs.join('\n')).not.toContain(state);
    },
  );

  it('sends protect() to the fallback when Kinde returns an error', async () => {
    await signIn();
    const { state } = await startStepUp('acr=mfa&return_to=/billing&auto=1&fallback=/settings');
    const { location } = await callback({ error: 'unmet_authentication_requirements', state: state! });
    expect(location).toBe(`${SITE}/settings?step_up_error=unmet_authentication_requirements`);
  });

  it('restores the session when the new tokens have the wrong acr', async () => {
    await signIn();
    const { finished } = await fullStepUp('acr=mfa&return_to=/billing', {});

    expect(finished.location).toBe(`${SITE}/billing?step_up_error=unmet`);
    expectPreviousSession();
    expect(attemptCookie()).toBeDefined();
  });

  it('accepts phr for mfa', async () => {
    await signIn();
    const { finished } = await fullStepUp('acr=mfa&return_to=/billing', { acr: 'phr' });
    expect(finished.location).toBe(`${SITE}/billing`);
  });

  it('rejects mfa for phr', async () => {
    await signIn();
    const { finished } = await fullStepUp('acr=phr&return_to=/billing', { acr: 'mfa' });
    expect(finished.location).toBe(`${SITE}/billing?step_up_error=unmet`);
    expectPreviousSession();
  });

  it('accepts a recent auth_time', async () => {
    await signIn();
    const { finished } = await fullStepUp('max_age=300&return_to=/billing', { auth_time: nowSeconds() - 10 });
    expect(finished.location).toBe(`${SITE}/billing`);
  });

  it('rejects a stale auth_time', async () => {
    await signIn();
    const { finished } = await fullStepUp('max_age=300&return_to=/billing', { auth_time: nowSeconds() - 1000 });
    expect(finished.location).toBe(`${SITE}/billing?step_up_error=unmet`);
    expectPreviousSession();
  });

  it('rejects a missing auth_time', async () => {
    await signIn();
    const { finished } = await fullStepUp('max_age=300&return_to=/billing', { acr: 'mfa' });
    expect(finished.location).toBe(`${SITE}/billing?step_up_error=unmet`);
    expectPreviousSession();
  });

  it('treats maxAge 0 as "since this step-up started"', async () => {
    await signIn();
    const started = await startStepUp('max_age=0&return_to=/billing');
    vi.setSystemTime(Date.now() + 5 * 60 * 1000);
    await issueTokens({ auth_time: nowSeconds() - 60 });
    const finished = await callback({ code: 'auth-code', state: started.state! });
    expect(finished.location).toBe(`${SITE}/billing`);
  });

  it('rejects maxAge 0 when the sign-in is older than the step-up', async () => {
    await signIn();
    const started = await startStepUp('max_age=0&return_to=/billing');
    await issueTokens({ auth_time: nowSeconds() - 120 });
    const finished = await callback({ code: 'auth-code', state: started.state! });
    expect(finished.location).toBe(`${SITE}/billing?step_up_error=unmet`);
    expectPreviousSession();
  });

  it('does not trust auth_time without step-up support, and keeps the attempt', async () => {
    await signIn();
    discovery = { issuer: ISSUER };
    const { finished } = await fullStepUp('max_age=300&return_to=/billing', { auth_time: nowSeconds() });
    expect(finished.location).toBe(`${SITE}/billing?step_up_error=unmet`);
    expectPreviousSession();
    expect(attemptCookie()).toBeDefined();
  });

  it('restores the session when the tokens belong to a different user', async () => {
    await signIn();
    const { finished } = await fullStepUp('acr=mfa&return_to=/billing', { acr: 'mfa', sub: 'kp_other_user' });
    expect(finished.location).toBe(`${SITE}/billing?step_up_error=unmet`);
    expectPreviousSession();
  });

  it('restores the session when a new token is not signed by Kinde', async () => {
    await signIn();
    const started = await startStepUp('acr=mfa&return_to=/billing');
    await issueTokens({ acr: 'mfa' });
    tokenResponse!.id_token = await sign({ acr: 'mfa' }, attackerKeys.privateKey);
    const finished = await callback({ code: 'auth-code', state: started.state! });
    expect(finished.location).toBe(`${SITE}/billing?step_up_error=unmet`);
    expectPreviousSession();
  });

  it('removes the extra chunks of a rejected token that was longer than the previous one', async () => {
    await signIn();
    const padding = 'x'.repeat(5000);
    const { issued, finished } = await fullStepUp('acr=mfa&return_to=/billing', { padding }, { padding });

    expect(issued.access_token.length).toBeGreaterThan(2 * storageSettings.maxLength);
    expect(finished.location).toBe(`${SITE}/billing?step_up_error=unmet`);
    expectPreviousSession();
    expect(chunkNames(StorageKeys.accessToken)).toEqual([`${prefix}${StorageKeys.accessToken}0`]);
    expect(chunkNames(StorageKeys.idToken)).toEqual([`${prefix}${StorageKeys.idToken}0`]);

    const sets = finished.sent.filter((op) => op.options.maxAge !== 0 && op.name.startsWith(`${prefix}accessToken`));
    const deletes = finished.sent.filter((op) => op.options.maxAge === 0 && op.name === `${prefix}accessToken2`);
    expect(deletes.length).toBeGreaterThan(0);
    for (const op of [...sets, ...deletes]) {
      expect(op.options).toMatchObject({ path: '/', domain: COOKIE_DOMAIN });
    }
  });

  it('deletes the old extra chunks with the cookie domain when the new token is shorter', async () => {
    await signIn({ padding: 'x'.repeat(5000) });
    const { finished } = await fullStepUp('acr=mfa&return_to=/billing', { acr: 'mfa' });

    expect(finished.location).toBe(`${SITE}/billing`);
    expect(chunkNames(StorageKeys.accessToken)).toEqual([`${prefix}${StorageKeys.accessToken}0`]);
    const deletes = finished.sent.filter((op) => op.options.maxAge === 0 && op.name === `${prefix}accessToken2`);
    expect(deletes.length).toBeGreaterThan(0);
    for (const op of deletes) expect(op.options).toMatchObject({ path: '/', domain: COOKIE_DOMAIN });
  });

  it('clears the new tokens when there was no session to restore', async () => {
    const { finished } = await fullStepUp('acr=mfa&return_to=/billing', { padding: 'x'.repeat(5000) });
    expect(finished.location).toBe(`${SITE}/billing?step_up_error=unmet`);
    for (const key of tokenKeys) expect(chunkNames(key)).toEqual([]);
  });

  it('restores the session when the code exchange fails', async () => {
    await signIn();
    const started = await startStepUp('acr=mfa&return_to=/billing');
    tokenResponse = { access_token: await sign({ acr: 'mfa' }), refresh_token: 'r', expires_in: 3600 };
    const finished = await callback({ code: 'auth-code', state: started.state! });
    expect(finished.location).toBe(`${SITE}/billing?step_up_error=unmet`);
    expectPreviousSession();
  });

  it('uses the stored requirement when the attempt cookie has gone', async () => {
    await signIn();
    const started = await startStepUp('acr=mfa&return_to=/billing');
    delete cookies[getStepUpAttemptCookieName()];
    await issueTokens({});
    const finished = await callback({ code: 'auth-code', state: started.state! });
    expect(finished.location).toBe(`${SITE}/billing?step_up_error=unmet`);
    expectPreviousSession();
  });

  it('never puts tokens or state in a URL or log', async () => {
    await signIn();
    const { started, issued, finished } = await fullStepUp('acr=mfa&return_to=/billing', {});
    const secrets = [
      started.state!,
      issued.access_token,
      issued.id_token,
      issued.refresh_token,
      previous.accessToken,
      previous.idToken,
    ];
    for (const secret of secrets) {
      expect(finished.location).not.toContain(secret);
      expect(logs.join('\n')).not.toContain(secret);
    }
  });
});

describe('plain login callback', () => {
  const startLogin = async () => {
    const outcome = await run(loginHandler, 'login');
    applyResponseCookies();
    return new URL(outcome.location!).searchParams.get('state')!;
  };

  it('signs the user in as before', async () => {
    const state = await startLogin();
    expect(readStepUpState(state).returnTo).toBeUndefined();
    const issued = await issueTokens({});
    const { location } = await callback({ code: 'auth-code', state });

    expect(location).toBe(SITE);
    expect(sessionTokens()).toEqual({
      accessToken: issued.access_token,
      idToken: issued.id_token,
      refreshToken: issued.refresh_token,
    });
  });

  it.each(['login_required', 'unmet_authentication_requirements'])(
    'goes to the post-logout URL when Kinde returns %s',
    async (error) => {
      const state = await startLogin();
      const { location } = await callback({ error, state });
      expect(location).toBe(SITE);
      expect(sessionTokens()).toEqual({ accessToken: null, idToken: null, refreshToken: null });
    },
  );

  it('treats a step-up state that does not match the stored one as a plain login', async () => {
    await signIn();
    const { state } = await startStepUp('acr=mfa&return_to=/billing');
    await startLogin();
    await issueTokens({});
    const { location } = await callback({ code: 'auth-code', state: state! });
    expect(location).toBe(SITE);
    expectPreviousSession();
  });
});

describe('step-up loop guard', () => {
  const auto = 'acr=mfa&return_to=/billing&auto=1&fallback=/settings';

  it('sends a second automatic attempt to the fallback', async () => {
    await signIn();
    await fullStepUp(auto, {});
    const second = await startStepUp(auto);
    expect(second.location).toBe(`${SITE}/settings?step_up_error=unmet`);
  });

  it('matches the page even when it carries the previous step_up_error', async () => {
    await signIn();
    await fullStepUp(auto, {});
    const second = await startStepUp(
      `acr=mfa&return_to=${encodeURIComponent('/billing?step_up_error=unmet')}&auto=1&fallback=/settings`,
    );
    expect(second.location).toBe(`${SITE}/settings?step_up_error=unmet`);
  });

  it('returns 403 when the fallback is the same page', async () => {
    await signIn();
    await fullStepUp('acr=mfa&return_to=/billing&auto=1&fallback=/billing', {});
    const second = await startStepUp('acr=mfa&return_to=/billing&auto=1&fallback=/billing?tab=2');
    expect(second.status).toBe(403);
  });

  it('lets a manual StepUpLink retry go to Kinde', async () => {
    await signIn();
    await fullStepUp(auto, {});
    const retry = await startStepUp('acr=mfa&return_to=/billing');
    expect(retry.authUrl).not.toBeNull();
  });

  it('applies after a failed manual attempt too', async () => {
    await signIn();
    await fullStepUp('acr=mfa&return_to=/billing', {});
    const next = await startStepUp(auto);
    expect(next.location).toBe(`${SITE}/settings?step_up_error=unmet`);
  });

  it('does not apply to a different requirement or page', async () => {
    await signIn();
    await fullStepUp(auto, {});
    expect((await startStepUp('acr=phr&return_to=/billing&auto=1&fallback=/settings')).authUrl).not.toBeNull();
    expect((await startStepUp('acr=mfa&return_to=/payouts&auto=1&fallback=/settings')).authUrl).not.toBeNull();
  });

  it('forgets the attempt after it succeeds', async () => {
    await signIn();
    await fullStepUp(auto, { acr: 'mfa' });
    expect((await startStepUp(auto)).authUrl).not.toBeNull();
  });

  it('forgets the attempt after ten minutes', async () => {
    await signIn();
    await fullStepUp(auto, {});
    vi.setSystemTime(Date.now() + STEP_UP_ATTEMPT_TTL_SECONDS * 1000);
    expect((await startStepUp(auto)).authUrl).not.toBeNull();
  });
});
