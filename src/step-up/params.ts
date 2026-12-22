import type { AcrValue } from '@kinde/js-utils';

/** Authentication context a step-up can ask for, and how recent it must be. */
export type StepUpRequirement = {
  /** `mfa`, or `phr` (a passkey). `phr` also satisfies `mfa`. */
  acr?: AcrValue;
  /** Maximum age, in seconds, of the user's last authentication. `0` is valid. */
  maxAge?: number;
};

/** Query parameter added to `returnTo` or `fallback` when a step-up does not succeed. */
export const STEP_UP_ERROR_PARAM = 'step_up_error';

/**
 * Values of `step_up_error`:
 * - `unmet`: the new tokens didn't meet the requirement, or the step-up couldn't be completed.
 * - `not_supported`: this Kinde environment doesn't support step-up for the requested `acr`.
 * - `unmet_authentication_requirements`, `login_required`: the OAuth error Kinde returned.
 */
export type StepUpErrorCode = 'unmet' | 'not_supported' | 'unmet_authentication_requirements' | 'login_required';

export const isAcrValue = (value: unknown): value is AcrValue => value === 'mfa' || value === 'phr';

export const isMaxAge = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Parses `max_age` from a query string. Undefined when absent, null when invalid. */
export const parseMaxAgeParam = (value: string | null): number | undefined | null => {
  if (value === null) return undefined;
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return isMaxAge(parsed) ? parsed : null;
};

/** Throws when a requirement passed in code is invalid, so a typo can't silently weaken it. */
export const assertStepUpRequirement = (requirement: StepUpRequirement): void => {
  if (requirement.acr === undefined && requirement.maxAge === undefined) {
    throw new Error('[Kinde] step-up requires acr or maxAge.');
  }
  if (requirement.acr !== undefined && !isAcrValue(requirement.acr)) {
    throw new Error(`[Kinde] acr must be "mfa" or "phr". Received ${String(requirement.acr)}.`);
  }
  if (requirement.maxAge !== undefined && !isMaxAge(requirement.maxAge)) {
    throw new Error(
      `[Kinde] maxAge must be a non-negative integer number of seconds. Received ${String(requirement.maxAge)}.`,
    );
  }
};
