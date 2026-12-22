import { isStepUpSupported, Scopes, StorageKeys, stepUp } from '@kinde/js-utils';
import { jwtDecoder } from '@kinde/jwt-decoder';
import { redirect } from '@tanstack/react-router';
import { KindeConfig } from '../../config';
import { kindeLog } from '../../logger';
import { isAcrValue, parseMaxAgeParam, type StepUpErrorCode } from '../../step-up/params';
import { pathnameOf, toSameOriginPath, toSiteUrl } from '../../step-up/url';
import { isSameStepUpAttempt, readStepUpAttempt, writeStepUpAttempt } from '../step-up-attempt';
import type { KindeRouteHandler } from '../types';

const badRequest = (message: string) => new Response(message, { status: 400 });

/** Where a step-up that didn't succeed sends the user: the fallback for `protect()`, else back. */
export const stepUpErrorRedirect = (
  target: { returnTo: string; fallback: string; auto: boolean },
  error: StepUpErrorCode,
): never => {
  throw redirect({
    href: toSiteUrl(target.auto ? target.fallback : target.returnTo, KindeConfig.env.KINDE_SITE_URL, error),
  });
};

// A fallback on the same page as returnTo would run protect() again and come straight back.
const stepUpRequired = () => new Response('Step-up authentication required', { status: 403 });

const orgCodeFromToken = (token: string | null): string | undefined => {
  if (!token) return undefined;
  try {
    const orgCode = jwtDecoder<{ org_code?: unknown }>(token)?.org_code;
    return typeof orgCode === 'string' && orgCode ? orgCode : undefined;
  } catch {
    return undefined;
  }
};

export const stepUpHandler: KindeRouteHandler = async (request, session) => {
  kindeLog.info('stepUpHandler: firing');
  const params = new URL(request.url).searchParams;
  const siteUrl = KindeConfig.env.KINDE_SITE_URL;
  const issuerUrl = KindeConfig.env.KINDE_ISSUER_URL;

  const acrParam = params.get('acr');
  if (acrParam !== null && !isAcrValue(acrParam)) {
    return badRequest('acr must be "mfa" or "phr".');
  }
  const acr = acrParam ?? undefined;
  const maxAge = parseMaxAgeParam(params.get('max_age'));
  if (maxAge === null) {
    return badRequest('max_age must be a non-negative integer number of seconds.');
  }
  if (acr === undefined && maxAge === undefined) {
    return badRequest('acr or max_age is required.');
  }

  const returnTo = toSameOriginPath(params.get('return_to'), siteUrl);
  const fallback = toSameOriginPath(params.get('fallback'), siteUrl);
  const auto = params.get('auto') === '1';
  const target = { returnTo, fallback, auto };
  const loopsBack = auto && pathnameOf(fallback) === pathnameOf(returnTo);

  // protect() sends the user here whenever the requirement is unmet. If the last attempt for this
  // page didn't meet it, asking again would loop, so give up and go to the fallback.
  if (auto) {
    const previous = readStepUpAttempt();
    if (previous && isSameStepUpAttempt(previous, { returnTo, acr, maxAge })) {
      kindeLog.info('stepUpHandler: an earlier attempt for this page did not meet the requirement');
      if (loopsBack) return stepUpRequired();
      return stepUpErrorRedirect(target, 'unmet');
    }
  }

  const orgCode =
    params.get('org_code') || orgCodeFromToken(await session.getUnverifiedSessionItem(StorageKeys.accessToken));

  let authUrl: URL;
  try {
    ({ url: authUrl } = await stepUp(issuerUrl, {
      clientId: KindeConfig.env.KINDE_CLIENT_ID,
      redirectURL: KindeConfig.callbackUrl,
      responseType: 'code',
      scope: [Scopes.openid, Scopes.profile, Scopes.email, Scopes.offline_access],
      supportsReauth: true,
      acr,
      maxAge,
      returnTo,
      orgCode,
    }));
  } catch (error) {
    // stepUp throws when acr is requested on an environment without step-up support. Discovery
    // is cached, so asking again costs nothing and tells that apart from an outage.
    if ((await isStepUpSupported(issuerUrl).catch(() => undefined)) === false) {
      kindeLog.info('stepUpHandler: step-up is not supported on this Kinde environment');
      if (loopsBack) return stepUpRequired();
      return stepUpErrorRedirect(target, 'not_supported');
    }
    throw error;
  }

  writeStepUpAttempt({ returnTo, acr, maxAge, auto, fallback, startedAt: Math.floor(Date.now() / 1000) });

  throw redirect({ href: authUrl.toString() });
};
