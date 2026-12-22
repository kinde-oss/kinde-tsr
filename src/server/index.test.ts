// Loads the real server entry, with nothing mocked, so a TanStack Start API that the installed
// version lacks fails here instead of on every request in an app.
vi.hoisted(() => {
  Object.assign(process.env, {
    KINDE_CLIENT_SECRET: 'test_secret',
    KINDE_CLIENT_ID: 'test_client_id',
    KINDE_ISSUER_URL: 'https://entry.kinde.com',
    KINDE_SITE_URL: 'https://myapp.com',
  });
});

it('loads @kinde/tsr/server', async () => {
  const entry = await import('./index');
  expect(typeof entry.kindeAuthHandler).toBe('function');
  expect(typeof entry.protect).toBe('function');
  expect(typeof entry.hasAuthenticationContext).toBe('function');
});

it("exports this SDK's hasAuthenticationContext rather than js-utils'", async () => {
  const entry = await import('./index');
  const own = await import('./authentication-context');
  expect(entry.hasAuthenticationContext).toBe(own.hasAuthenticationContext);
});
