import { hasAuthenticationContext, isStepUpSupported, readAuthenticationContext } from '@kinde/js-utils';
import { jwtDecoder } from '@kinde/jwt-decoder';
import { isAcrValue, isMaxAge, type StepUpRequirement } from './params';

/** Seconds of difference allowed between this server's clock and Kinde's. */
export const STEP_UP_CLOCK_SKEW_SECONDS = 30;

export type MeetsStepUpRequirementParams = {
  idToken?: string | null;
  accessToken?: string | null;
  requirement: StepUpRequirement;
  /** The configured Kinde domain. Discovery is read from it, never from the token's issuer. */
  issuerUrl: string;
  /**
   * When the step-up started, in seconds since the epoch. With it, `maxAge: 0` means
   * "authenticated since this step-up started" rather than "zero seconds ago".
   */
  startedAt?: number;
  /** Current time in seconds since the epoch. Defaults to now. */
  now?: number;
};

const decode = (token: string | null | undefined) => {
  if (!token) return null;
  try {
    return jwtDecoder(token) ?? null;
  } catch {
    return null;
  }
};

/**
 * Whether the tokens meet `requirement`. It only decodes them: the caller must already have
 * verified them. Safe to run on the server and in the browser.
 *
 * - `phr` satisfies `mfa`.
 * - `maxAge` needs `auth_time`. It is ignored, so the check fails, when the token has none or
 *   when Kinde's discovery document doesn't advertise step-up support, because `auth_time`
 *   can't be trusted there.
 * - Allows `STEP_UP_CLOCK_SKEW_SECONDS` of skew either way.
 */
export const meetsStepUpRequirement = async ({
  idToken,
  accessToken,
  requirement,
  issuerUrl,
  startedAt,
  now = Math.floor(Date.now() / 1000),
}: MeetsStepUpRequirementParams): Promise<boolean> => {
  const { acr, maxAge } = requirement;
  if (acr === undefined && maxAge === undefined) return false;
  if (acr !== undefined && !isAcrValue(acr)) return false;
  if (maxAge !== undefined && !isMaxAge(maxAge)) return false;

  const idClaims = decode(idToken);
  const accessClaims = decode(accessToken);
  // acr and auth_time come from the ID token, so it must be the same user's as the access token.
  if (idClaims && accessClaims && idClaims.sub !== accessClaims.sub) return false;

  const context = readAuthenticationContext({ idToken: idClaims, accessToken: accessClaims });
  if (!context) return false;

  if (maxAge === undefined) {
    return hasAuthenticationContext(context, { acr }, now);
  }

  let supported = false;
  try {
    supported = await isStepUpSupported(issuerUrl);
  } catch {
    supported = false;
  }

  const authTime = supported ? context.authTime : null;
  if (authTime === null || authTime > now + STEP_UP_CLOCK_SKEW_SECONDS) {
    return hasAuthenticationContext({ ...context, authTime: null }, { acr, maxAge }, now);
  }

  // js-utils rejects an authTime even a second in the future, so clamp it to now, and widen
  // maxAge by the skew so a slightly slow clock doesn't fail a fresh sign-in.
  const earliest = maxAge === 0 && startedAt !== undefined ? startedAt - STEP_UP_CLOCK_SKEW_SECONDS : null;
  const allowedAge = earliest === null ? maxAge + STEP_UP_CLOCK_SKEW_SECONDS : Math.max(0, now - earliest);

  return hasAuthenticationContext({ ...context, authTime: Math.min(authTime, now) }, { acr, maxAge: allowedAge }, now);
};
