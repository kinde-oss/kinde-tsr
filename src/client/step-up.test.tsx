// @vitest-environment jsdom

import { StepUpRequiredError } from '@kinde/js-utils';
import { KindeContext, type KindeContextProps } from '@kinde-oss/kinde-auth-react';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { render, renderHook, screen } from '@testing-library/react';
import { type ReactNode, useContext } from 'react';
import { StepUpContext } from './components/internal/StepUpContext';
import { StepUpLink } from './components/StepUpLink';
import { navigateToUrl } from './navigate';
import { handleStepUpChallenge, navigateToStepUp } from './step-up';

vi.mock('../config', () => ({
  KindeConfig: {
    env: { KINDE_CLIENT_ID: 'test_id', KINDE_ISSUER_URL: 'https://test.kinde.com' },
    stepUpUrl: 'https://myapp.com/api/auth/step-up',
  },
}));
vi.mock('./navigate', () => ({ navigateToUrl: vi.fn() }));

const STEP_UP = 'https://myapp.com/api/auth/step-up';
const navigatedTo = () => {
  const url = new URL(vi.mocked(navigateToUrl).mock.lastCall![0]);
  expect(url.origin + url.pathname).toBe(STEP_UP);
  return Object.fromEntries(url.searchParams);
};

const challenge = (header: string | null, status = 401) =>
  new Response(null, { status, headers: header ? { 'WWW-Authenticate': header } : {} });

beforeEach(() => {
  vi.mocked(navigateToUrl).mockReset();
  window.history.replaceState(null, '', '/billing?tab=1#cards');
});

describe('stepUp', () => {
  it('goes to the step-up route and returns to the current page', async () => {
    await navigateToStepUp({ acr: 'mfa', maxAge: 300 });
    expect(navigatedTo()).toEqual({ acr: 'mfa', max_age: '300', return_to: '/billing?tab=1#cards' });
  });

  it('passes returnTo and orgCode', async () => {
    await navigateToStepUp({ acr: 'phr', returnTo: '/payouts', orgCode: 'org_123' });
    expect(navigatedTo()).toEqual({ acr: 'phr', return_to: '/payouts', org_code: 'org_123' });
  });

  it('never marks the attempt as automatic', async () => {
    await navigateToStepUp({ maxAge: 0 });
    expect(navigatedTo()).not.toHaveProperty('auto');
  });

  it('rejects an invalid requirement without navigating', async () => {
    await expect(navigateToStepUp({})).rejects.toThrow('requires acr or maxAge');
    await expect(navigateToStepUp({ acr: 'loa2' as 'mfa' })).rejects.toThrow('acr must be');
    await expect(navigateToStepUp({ maxAge: 1.5 })).rejects.toThrow('maxAge must be');
    expect(navigateToUrl).not.toHaveBeenCalled();
  });
});

describe('handleStepUpChallenge', () => {
  it('starts a step-up for an RFC 9470 challenge', async () => {
    const response = challenge('Bearer error="insufficient_user_authentication", acr_values="mfa", max_age="60"');
    expect(await handleStepUpChallenge(response)).toBe(true);
    expect(navigatedTo()).toEqual({ acr: 'mfa', max_age: '60', return_to: '/billing?tab=1#cards' });
  });

  it('accepts a StepUpRequiredError and passes options', async () => {
    expect(await handleStepUpChallenge(new StepUpRequiredError({ acr: 'phr' }), { returnTo: '/payouts' })).toBe(true);
    expect(navigatedTo()).toEqual({ acr: 'phr', return_to: '/payouts' });
  });

  it('accepts a StepUpRequiredError from another copy of js-utils', async () => {
    const foreign = Object.assign(new Error('step up'), { name: 'StepUpRequiredError', acr: 'mfa', maxAge: null });
    expect(await handleStepUpChallenge(foreign as unknown as StepUpRequiredError)).toBe(true);
  });

  it.each([
    ['a successful response', challenge(null, 200)],
    ['a 401 without a challenge', challenge(null)],
    ['an invalid_token challenge', challenge('Bearer error="invalid_token"')],
    [
      'a challenge with an acr this SDK does not know',
      challenge('Bearer error="insufficient_user_authentication", acr_values="loa2"'),
    ],
  ])('resolves false for %s', async (_, response) => {
    expect(await handleStepUpChallenge(response)).toBe(false);
    expect(navigateToUrl).not.toHaveBeenCalled();
  });

  it('resolves false when the page already shows a step-up error, so it does not loop', async () => {
    window.history.replaceState(null, '', '/billing?step_up_error=unmet');
    const response = challenge('Bearer error="insufficient_user_authentication", acr_values="mfa"');
    expect(await handleStepUpChallenge(response)).toBe(false);
    expect(navigateToUrl).not.toHaveBeenCalled();
  });
});

describe('StepUpContext', () => {
  const login = vi.fn();
  const stepUp = vi.fn();
  const handle = vi.fn();
  const getAuthenticationContext = vi.fn();
  const base = {
    isAuthenticated: true,
    isLoading: false,
    login,
    stepUp,
    handleStepUpChallenge: handle,
    getAuthenticationContext,
  } as unknown as KindeContextProps;

  const wrapper = ({ children }: { children: ReactNode }) => (
    <KindeContext.Provider value={base}>
      <StepUpContext>{children}</StepUpContext>
    </KindeContext.Provider>
  );

  it('replaces stepUp and handleStepUpChallenge', () => {
    const { result } = renderHook(() => useContext(KindeContext), { wrapper });
    expect(result.current?.stepUp).toBe(navigateToStepUp);
    expect(result.current?.handleStepUpChallenge).toBe(handleStepUpChallenge);
  });

  it('leaves every other method and field alone', () => {
    const { result } = renderHook(() => useContext(KindeContext), { wrapper });
    expect(result.current?.login).toBe(login);
    expect(result.current?.getAuthenticationContext).toBe(getAuthenticationContext);
    expect(result.current?.isAuthenticated).toBe(true);
    expect(result.current?.isLoading).toBe(false);
  });

  it('keeps a missing context missing', () => {
    const { result } = renderHook(() => useContext(KindeContext), {
      wrapper: ({ children }) => <StepUpContext>{children}</StepUpContext>,
    });
    expect(result.current).toBeNull();
  });
});

describe('StepUpLink', () => {
  const renderAt = async (path: string, link: ReactNode) => {
    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const router = createRouter({
      history: createMemoryHistory({ initialEntries: [path] }),
      routeTree: rootRoute.addChildren([
        createRoute({ getParentRoute: () => rootRoute, path: '/billing', component: () => link }),
      ]),
    });
    render(<RouterProvider router={router} />);
    return (await screen.findByRole('link')) as HTMLAnchorElement;
  };

  it('is a plain link to the step-up route that returns to the current page', async () => {
    const link = await renderAt(
      '/billing?tab=1',
      <StepUpLink acr="mfa" maxAge={300} className="verify">
        Verify
      </StepUpLink>,
    );
    const url = new URL(link.href);
    expect(url.origin + url.pathname).toBe(STEP_UP);
    expect(Object.fromEntries(url.searchParams)).toEqual({ acr: 'mfa', max_age: '300', return_to: '/billing?tab=1' });
    expect(link.className).toBe('verify');
    expect(link.textContent).toBe('Verify');
  });

  it('leaves the hash out, so the server and the browser render the same href', async () => {
    const link = await renderAt('/billing?tab=1#cards', <StepUpLink acr="mfa">Verify</StepUpLink>);
    expect(new URL(link.href).searchParams.get('return_to')).toBe('/billing?tab=1');
  });

  it('uses returnTo when given', async () => {
    const link = await renderAt(
      '/billing',
      <StepUpLink acr="phr" returnTo="/payouts">
        Verify
      </StepUpLink>,
    );
    expect(new URL(link.href).searchParams.get('return_to')).toBe('/payouts');
  });
});
