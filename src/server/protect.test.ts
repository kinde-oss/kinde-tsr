import { has } from '@kinde/js-utils';
import { getRouterInstance } from '@tanstack/react-start';
import { checkStepUpRequirement } from './fns/check-step-up';
import { getSession } from './fns/get-session';
import { protect } from './protect';

vi.hoisted(() => {
  Object.assign(process.env, {
    KINDE_CLIENT_SECRET: 'test_secret',
    KINDE_CLIENT_ID: 'test_client_id',
    KINDE_ISSUER_URL: 'https://protect.kinde.com',
    KINDE_SITE_URL: 'https://myapp.com',
  });
});

vi.mock('./fns/get-session', () => ({ getSession: vi.fn() }));
// createServerFn needs TanStack Start's compiler. Run the check it wraps directly.
vi.mock('./fns/check-step-up', async () => {
  const { meetsStepUpRequirement } = await import('../step-up/context');
  return {
    checkStepUpRequirement: vi.fn((input: Parameters<typeof meetsStepUpRequirement>[0]) =>
      meetsStepUpRequirement({ ...input, issuerUrl: process.env.KINDE_ISSUER_URL as string }),
    ),
  };
});
vi.mock('@tanstack/react-start', () => ({ getRouterInstance: vi.fn() }));
vi.mock('@kinde/js-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kinde/js-utils')>()),
  has: vi.fn(),
}));
// protect() must check the tokens getSession returns, never the request's cookies.
vi.mock('@tanstack/react-start/server', () => ({
  getCookies: () => {
    throw new Error('protect() read the cookies');
  },
  getCookie: () => {
    throw new Error('protect() read the cookies');
  },
}));

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
// getSession has already verified these tokens, so protect() only decodes them.
const token = (claims: Record<string, unknown>) =>
  `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ sub: 'kp_user', ...claims })}.signature`;
const nowSeconds = () => Math.floor(Date.now() / 1000);

const fetchMock = vi.fn(async () => Response.json({ acr_values_supported: ['mfa', 'phr'] }));
vi.stubGlobal('fetch', fetchMock);

const signedIn = (claims: Record<string, unknown>) => {
  vi.mocked(getSession).mockResolvedValue({
    message: 'SESSION_VALID',
    items: { accessToken: token(claims), idToken: token(claims) },
  });
};

const redirectFrom = async (promise: Promise<unknown>) => {
  const error = (await promise.then(
    () => null,
    (thrown) => thrown,
  )) as { options: Record<string, unknown> } | null;
  return error?.options ?? null;
};

const stepUpQuery = (href: unknown) => {
  const url = new URL(String(href));
  expect(url.origin + url.pathname).toBe('https://myapp.com/api/auth/step-up');
  return Object.fromEntries(url.searchParams);
};

beforeEach(() => {
  vi.mocked(checkStepUpRequirement).mockClear();
  vi.mocked(getSession).mockReset();
  vi.mocked(has).mockReset();
  vi.mocked(getRouterInstance).mockReset();
  vi.mocked(getRouterInstance).mockReturnValue({
    latestLocation: { href: '/billing?tab=1', publicHref: '/billing?tab=1' },
  } as never);
  fetchMock.mockClear();
});

describe('protect without step-up parameters', () => {
  it('lets a signed-in user through without reading the location or discovery', async () => {
    signedIn({});
    await expect(protect()).resolves.toBeUndefined();
    await expect(protect({ redirectTo: '/login' })).resolves.toBeUndefined();
    expect(getRouterInstance).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(checkStepUpRequirement).not.toHaveBeenCalled();
  });

  it('still redirects a signed-out user to redirectTo', async () => {
    vi.mocked(getSession).mockResolvedValue({ message: 'SESSION_TERMINATE' });
    expect(await redirectFrom(protect())).toMatchObject({ to: '/' });
    expect(await redirectFrom(protect({ redirectTo: '/login' }))).toMatchObject({ to: '/login' });
  });
});

describe('protect with step-up parameters', () => {
  it('lets the user through when the requirement is met', async () => {
    signedIn({ acr: 'phr', auth_time: nowSeconds() - 10 });
    await expect(protect({ acr: 'mfa', maxAge: 300 })).resolves.toBeUndefined();
  });

  it('starts a step-up with a full page load when the requirement is unmet', async () => {
    signedIn({});
    const options = await redirectFrom(protect({ acr: 'mfa' }));

    expect(options?.reloadDocument).toBe(true);
    expect(stepUpQuery(options?.href)).toEqual({
      acr: 'mfa',
      return_to: '/billing?tab=1',
      auto: '1',
      fallback: '/',
    });
  });

  it('passes maxAge, returnTo and stepUpFallback', async () => {
    signedIn({ acr: 'mfa', auth_time: nowSeconds() - 1000 });
    const options = await redirectFrom(
      protect({ acr: 'mfa', maxAge: 300, returnTo: '/payouts', stepUpFallback: '/settings' }),
    );
    expect(stepUpQuery(options?.href)).toEqual({
      acr: 'mfa',
      max_age: '300',
      return_to: '/payouts',
      auto: '1',
      fallback: '/settings',
    });
    expect(getRouterInstance).not.toHaveBeenCalled();
  });

  it('checks the tokens getSession just refreshed, on the server', async () => {
    signedIn({ acr: 'mfa' });
    await expect(protect({ acr: 'mfa' })).resolves.toBeUndefined();
    const { items } = (await vi.mocked(getSession).mock.results[0]!.value) as { items: Record<string, string> };
    expect(checkStepUpRequirement).toHaveBeenCalledWith({
      idToken: items.idToken,
      accessToken: items.accessToken,
      requirement: { acr: 'mfa', maxAge: undefined },
    });
  });

  it('does not accept an ID token from another user', async () => {
    vi.mocked(getSession).mockResolvedValue({
      message: 'SESSION_VALID',
      items: { accessToken: token({}), idToken: token({ sub: 'kp_attacker', acr: 'phr' }) },
    });
    expect((await redirectFrom(protect({ acr: 'mfa' })))?.reloadDocument).toBe(true);
  });

  it('checks that the user is signed in first', async () => {
    vi.mocked(getSession).mockResolvedValue({ message: 'SESSION_TERMINATE' });
    expect(await redirectFrom(protect({ acr: 'mfa', redirectTo: '/login' }))).toMatchObject({ to: '/login' });
  });

  it('checks has before the step-up', async () => {
    signedIn({});
    vi.mocked(has).mockResolvedValue(false);
    expect(await redirectFrom(protect({ acr: 'mfa', has: { roles: ['admin'] }, redirectTo: '/no' }))).toMatchObject({
      to: '/no',
    });
    vi.mocked(has).mockResolvedValue(true);
    expect((await redirectFrom(protect({ acr: 'mfa', has: { roles: ['admin'] } })))?.reloadDocument).toBe(true);
  });

  it('uses / as returnTo when the location is unknown on the server', async () => {
    signedIn({});
    vi.mocked(getRouterInstance).mockReturnValue(undefined as never);
    const options = await redirectFrom(protect({ acr: 'mfa' }));
    expect(stepUpQuery(options?.href).return_to).toBe('/');
  });

  it('throws for an invalid requirement instead of ignoring it', async () => {
    signedIn({ acr: 'mfa' });
    await expect(protect({ acr: 'loa2' as 'mfa' })).rejects.toThrow('acr must be "mfa" or "phr"');
    await expect(protect({ maxAge: -5 })).rejects.toThrow('maxAge must be a non-negative integer');
  });
});
