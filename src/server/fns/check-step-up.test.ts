import { checkStepUpRequirement, runStepUpCheck } from './check-step-up';

vi.hoisted(() => {
  Object.assign(process.env, {
    KINDE_CLIENT_SECRET: 'test_secret',
    KINDE_CLIENT_ID: 'test_client_id',
    KINDE_ISSUER_URL: 'https://check.kinde.com',
    KINDE_SITE_URL: 'https://myapp.com',
  });
});

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = (claims: Record<string, unknown>) =>
  `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ sub: 'kp_user', ...claims })}.signature`;

it('is a server function built without a validator method', () => {
  expect(typeof checkStepUpRequirement).toBe('function');
});

describe('runStepUpCheck', () => {
  it('checks valid input', async () => {
    const idToken = token({ acr: 'mfa' });
    const accessToken = token({ acr: 'mfa' });
    expect(await runStepUpCheck({ idToken, accessToken, requirement: { acr: 'mfa' } })).toBe(true);
    expect(await runStepUpCheck({ idToken, accessToken, requirement: { acr: 'phr' } })).toBe(false);
  });

  it.each([
    ['nothing', undefined],
    ['missing tokens', { requirement: { acr: 'mfa' } }],
    ['a token that is not a string', { idToken: 1, accessToken: 'x', requirement: { acr: 'mfa' } }],
    ['an invalid acr', { idToken: 'x', accessToken: 'x', requirement: { acr: 'MFA' } }],
    ['an invalid maxAge', { idToken: 'x', accessToken: 'x', requirement: { maxAge: '60' } }],
  ])('rejects %s', async (_, input) => {
    await expect(runStepUpCheck(input)).rejects.toThrow('[Kinde]');
  });
});
