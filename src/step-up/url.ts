import type { AcrValue } from '@kinde/js-utils';
import { STEP_UP_ERROR_PARAM, type StepUpErrorCode } from './params';

// returnTo travels inside the OAuth state, so keep it to a sensible size.
const MAX_PATH_LENGTH = 2048;

/**
 * Resolves `value` against `siteUrl` and returns only its path, query and hash when it has the
 * same origin as `siteUrl`. Anything else, including protocol-relative and backslash URLs,
 * becomes `/`. A `step_up_error` left over from an earlier attempt is dropped, so it can't make
 * the same page look like a different one.
 */
export const toSameOriginPath = (value: string | null | undefined, siteUrl: string): string => {
  if (!value || value.length > MAX_PATH_LENGTH) return '/';

  let url: URL;
  let site: URL;
  try {
    site = new URL(siteUrl);
    url = new URL(value, siteUrl);
  } catch {
    return '/';
  }

  if (url.origin !== site.origin) return '/';
  if (url.searchParams.has(STEP_UP_ERROR_PARAM)) url.searchParams.delete(STEP_UP_ERROR_PARAM);

  // A path that starts with `//` would be read as another host once it is used as a URL.
  const pathname = url.pathname.replace(/^\/{2,}/, '/');
  return `${pathname}${url.search}${url.hash}`;
};

/**
 * Absolute URL on the site for a same-origin path, checked again so a value that slipped past
 * `toSameOriginPath` can't redirect elsewhere. Adds `step_up_error` when `error` is given.
 */
export const toSiteUrl = (path: string, siteUrl: string, error?: StepUpErrorCode): string => {
  const site = new URL(siteUrl);
  let url = new URL(toSameOriginPath(path, siteUrl), site.origin);
  if (url.origin !== site.origin) url = new URL('/', site.origin);
  if (error) url.searchParams.set(STEP_UP_ERROR_PARAM, error);
  return url.toString();
};

/** Path of a same-origin path, used to tell whether a fallback would lead back to the same page. */
export const pathnameOf = (path: string): string => new URL(path, 'https://step-up.invalid').pathname;

export type StepUpUrlParams = {
  acr?: AcrValue;
  maxAge?: number;
  returnTo?: string;
  fallback?: string;
  orgCode?: string;
  /** Set by `protect()`, so the step-up route can stop a redirect loop. */
  auto?: boolean;
};

/** URL of this SDK's step-up route with its query parameters. */
export const buildStepUpUrl = (stepUpUrl: string, params: StepUpUrlParams): string => {
  const url = new URL(stepUpUrl);
  if (params.acr !== undefined) url.searchParams.set('acr', params.acr);
  if (params.maxAge !== undefined) url.searchParams.set('max_age', String(params.maxAge));
  if (params.returnTo !== undefined) url.searchParams.set('return_to', params.returnTo);
  if (params.orgCode) url.searchParams.set('org_code', params.orgCode);
  if (params.auto) {
    url.searchParams.set('auto', '1');
    if (params.fallback !== undefined) url.searchParams.set('fallback', params.fallback);
  }
  return url.toString();
};
