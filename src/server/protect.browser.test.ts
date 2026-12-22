// @vitest-environment jsdom
// beforeLoad also runs in the browser on client-side navigation. This runs a real router there to
// check that protect() leaves it with a full page load to the step-up route.
import { createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { getSession } from './fns/get-session';
import { protect } from './protect';

vi.hoisted(() => {
  Object.assign(process.env, {
    KINDE_CLIENT_ID: 'test_client_id',
    KINDE_ISSUER_URL: 'https://browser.kinde.com',
    // jsdom's own origin, so the router can't decide on a page load by itself for another origin.
    KINDE_SITE_URL: 'http://localhost:3000',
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
// What TanStack Start compiles getRouterInstance to in the browser.
vi.mock('@tanstack/react-start', () => ({
  getRouterInstance: () => (window as unknown as { __TSR_ROUTER__: unknown }).__TSR_ROUTER__,
}));

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = (claims: Record<string, unknown>) =>
  `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ sub: 'kp_user', ...claims })}.signature`;

const setUpRouter = () => {
  const rootRoute = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/'] }),
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/' }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/billing',
        beforeLoad: () => protect({ acr: 'mfa', stepUpFallback: '/' }),
      }),
    ]),
  });
  (window as unknown as { __TSR_ROUTER__: unknown }).__TSR_ROUTER__ = router;
  return router;
};

it('runs in the browser, on the site origin', () => {
  expect(window.location.origin).toBe('http://localhost:3000');
});

it('leaves a client-side navigation with a full page load to the step-up route', async () => {
  vi.mocked(getSession).mockResolvedValue({
    message: 'SESSION_VALID',
    items: { accessToken: token({}), idToken: token({}) },
  });
  const router = setUpRouter();
  await router.load();

  const navigate = vi.spyOn(router, 'navigate');
  const documentNavigation = () =>
    navigate.mock.calls.map(([options]) => options).find((options) => options.reloadDocument);

  // Without React, nothing subscribes the router to history, so load as the Transitioner would.
  // The router then calls window.location.replace, which jsdom reports as not implemented. Some
  // router versions never settle the load once the document is leaving, so don't wait for it.
  void router.navigate({ href: '/billing?tab=1' }).then(() => router.load());
  await vi.waitFor(() => expect(documentNavigation()).toBeDefined());

  const redirect = documentNavigation();
  expect(redirect).toMatchObject({ reloadDocument: true, replace: true });
  // On the same origin the router turns the href into a path.
  const url = new URL(String(redirect?.href), window.location.origin);
  expect(url.origin + url.pathname).toBe('http://localhost:3000/api/auth/step-up');
  // The page being loaded, not the page the user came from.
  expect(Object.fromEntries(url.searchParams)).toEqual({
    acr: 'mfa',
    return_to: '/billing?tab=1',
    auto: '1',
    fallback: '/',
  });
});

it('ignores the step-up while preloading', async () => {
  vi.mocked(getSession).mockResolvedValue({
    message: 'SESSION_VALID',
    items: { accessToken: token({}), idToken: token({}) },
  });
  const router = setUpRouter();
  await router.load();
  const navigate = vi.spyOn(router, 'navigate');

  await router.preloadRoute({ to: '/billing' } as never);

  expect(navigate).not.toHaveBeenCalled();
});
