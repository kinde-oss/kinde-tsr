import { getActiveStorage, StorageKeys, storageSettings } from '@kinde/js-utils';
import { hasAuthenticationContext } from './authentication-context';
import { TanstackStore } from './store';

const ISSUER = 'https://context.kinde.com';
const CLIENT_ID = 'test_client_id';

const cookies = vi.hoisted(() => {
  Object.assign(process.env, {
    KINDE_CLIENT_SECRET: 'test_secret',
    KINDE_CLIENT_ID: 'test_client_id',
    KINDE_ISSUER_URL: 'https://context.kinde.com',
    KINDE_SITE_URL: 'https://myapp.com',
  });
  return {} as Record<string, string>;
});

vi.mock('@tanstack/react-start/server', () => ({
  getCookies: () => ({ ...cookies }),
  getCookie: (key: string) => cookies[key],
  setCookie: vi.fn(),
  deleteCookie: vi.fn(),
}));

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
    sub: 'kp_user',
    iat: nowSeconds(),
    exp: nowSeconds() + 3600,
    ...claims,
  });
  const signature = await crypto.subtle.sign(RS256, key, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${Buffer.from(signature).toString('base64url')}`;
};

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url === `${ISSUER}/.well-known/jwks`) {
    return Response.json({
      keys: [{ ...(await crypto.subtle.exportKey('jwk', kindeKeys.publicKey)), kid: 'kinde-key', alg: 'RS256' }],
    });
  }
  if (url === `${ISSUER}/.well-known/openid-configuration`) return Response.json({ acr_values_supported: ['mfa'] });
  throw new Error(`unexpected fetch ${url}`);
});
vi.stubGlobal('fetch', fetchMock);

const signIn = (accessToken: string, idToken: string) => {
  cookies[`${storageSettings.keyPrefix}${StorageKeys.accessToken}0`] = accessToken;
  cookies[`${storageSettings.keyPrefix}${StorageKeys.idToken}0`] = idToken;
};

beforeEach(() => {
  for (const key of Object.keys(cookies)) delete cookies[key];
});

describe('hasAuthenticationContext(requirement)', () => {
  it('works as the first thing a server process runs', async () => {
    expect(getActiveStorage()).toBeNull();
    signIn(await sign({ acr: 'mfa' }), await sign({ acr: 'mfa' }));

    expect(await hasAuthenticationContext({ acr: 'mfa' })).toBe(true);
    expect(getActiveStorage()).toBeInstanceOf(TanstackStore);
  });

  it('rejects an unmet requirement', async () => {
    signIn(await sign({}), await sign({}));
    expect(await hasAuthenticationContext({ acr: 'mfa' })).toBe(false);
  });

  it('allows the same 30 seconds of clock skew as protect(), reading discovery from KINDE_ISSUER_URL', async () => {
    signIn(await sign(), await sign({ auth_time: nowSeconds() - 320 }));
    expect(await hasAuthenticationContext({ maxAge: 300 })).toBe(true);
    const urls = fetchMock.mock.calls.map(([input]) => String(input instanceof Request ? input.url : input));
    expect(urls).toContain(`${ISSUER}/.well-known/openid-configuration`);
    signIn(await sign(), await sign({ auth_time: nowSeconds() - 340 }));
    expect(await hasAuthenticationContext({ maxAge: 300 })).toBe(false);
  });

  it('rejects an ID token that is not signed by Kinde', async () => {
    signIn(await sign({}), await sign({ acr: 'phr' }, attackerKeys.privateKey));
    expect(await hasAuthenticationContext({ acr: 'mfa' })).toBe(false);
  });

  it("rejects another user's ID token", async () => {
    signIn(await sign({}), await sign({ acr: 'phr', sub: 'kp_attacker' }));
    expect(await hasAuthenticationContext({ acr: 'mfa' })).toBe(false);
  });

  it('is false when signed out', async () => {
    expect(await hasAuthenticationContext({ acr: 'mfa' })).toBe(false);
  });

  it('throws for an invalid requirement', async () => {
    await expect(hasAuthenticationContext({ acr: 'MFA' as 'mfa' })).rejects.toThrow('acr must be "mfa" or "phr"');
    await expect(hasAuthenticationContext({})).rejects.toThrow('requires acr or maxAge');
  });
});

describe('hasAuthenticationContext(context, requirement)', () => {
  it('compares a context like js-utils does', () => {
    const context = { acr: 'phr' as const, amr: [], authTime: 1000 };
    expect(hasAuthenticationContext(context, { acr: 'mfa' }, 1100)).toBe(true);
    expect(hasAuthenticationContext(context, { maxAge: 50 }, 1100)).toBe(false);
  });
});
