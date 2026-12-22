import { type AcrValue, has } from '@kinde/js-utils';
import { redirect } from '@tanstack/react-router';
import { getRouterInstance } from '@tanstack/react-start';
import { KindeConfig } from '../config';
import { kindeLog } from '../logger';
import { assertStepUpRequirement } from '../step-up/params';
import { buildStepUpUrl } from '../step-up/url';
import { checkStepUpRequirement } from './fns/check-step-up';
import { getSession } from './fns/get-session';

// TODO:
// Temporary fix due to lack of type export
type HasParams = Parameters<typeof has>[0];
export type ProtectParams = {
  has?: HasParams;
  redirectTo?: string;
  /** Require this authentication context: `mfa`, or `phr` (a passkey). `phr` also satisfies `mfa`. */
  acr?: AcrValue;
  /** Require the user to have signed in within this many seconds. */
  maxAge?: number;
  /** Same-origin path to return to after the step-up. Defaults to the page being loaded. */
  returnTo?: string;
  /** Same-origin path to send the user to when a step-up doesn't meet the requirement. Defaults to `/`. */
  stepUpFallback?: string;
};

// The location being loaded. beforeLoad runs before the browser's URL changes, so ask the router.
const getLoadingHref = async (): Promise<string> => {
  try {
    const location = (await getRouterInstance())?.latestLocation;
    if (location) return location.publicHref ?? location.href;
  } catch (error) {
    kindeLog.warn('protect: could not read the router location', error);
  }
  if (typeof window !== 'undefined') {
    return `${window.location.pathname}${window.location.search}${window.location.hash}`;
  }
  return '/';
};

export const protect = async (params?: ProtectParams) => {
  kindeLog.info('protect: Starting protection check');
  const stepUpRequirement =
    params?.acr !== undefined || params?.maxAge !== undefined ? { acr: params.acr, maxAge: params.maxAge } : null;
  if (stepUpRequirement) assertStepUpRequirement(stepUpRequirement);

  const sessionResult = await getSession();

  if (sessionResult.message !== 'SESSION_VALID') {
    kindeLog.info('protect: User is not authenticated, redirecting to:', params?.redirectTo);
    throw redirect({
      to: params?.redirectTo ?? '/',
    });
  }

  if (params?.has) {
    kindeLog.info('protect: User provided hasParams, checking if user meets the required conditions', params.has);
    let doesHave = false;
    try {
      doesHave = await has(params.has);
    } catch (error) {
      kindeLog.error('protect: Error occurred while checking user permissions', error);
      throw redirect({
        to: params?.redirectTo ?? '/',
      });
    }

    if (!doesHave) {
      kindeLog.info('protect: User does not meet the required conditions, redirecting to:', params?.redirectTo);
      throw redirect({
        to: params?.redirectTo ?? '/',
      });
    }
  }

  if (stepUpRequirement) {
    // getSession may have just refreshed the tokens, and the store can't read cookies written in
    // this request (or any httpOnly cookie in the browser), so check the tokens it returned. The
    // check runs on the server so the browser's clock and network can't make it disagree with the
    // callback and send the user round again.
    const met = await checkStepUpRequirement({
      data: {
        idToken: sessionResult.items.idToken,
        accessToken: sessionResult.items.accessToken,
        requirement: stepUpRequirement,
      },
    });

    if (!met) {
      kindeLog.info('protect: authentication context does not meet the requirement, starting a step-up');
      // The step-up route is a server route outside the router, so this must load a new document.
      throw redirect({
        href: buildStepUpUrl(KindeConfig.stepUpUrl, {
          ...stepUpRequirement,
          auto: true,
          returnTo: params?.returnTo ?? (await getLoadingHref()),
          fallback: params?.stepUpFallback ?? '/',
        }),
        reloadDocument: true,
      });
    }
  }
};
