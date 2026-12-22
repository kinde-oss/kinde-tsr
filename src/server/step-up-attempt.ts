import { type AcrValue, storageSettings } from '@kinde/js-utils';
import { deleteCookie, getCookie, setCookie } from '@tanstack/react-start/server';
import { STEP_UP_CLOCK_SKEW_SECONDS } from '../step-up/context';
import { isAcrValue, isMaxAge } from '../step-up/params';
import { getSessionCookieOptions } from './store';

/** How long a step-up attempt is remembered, in seconds. */
export const STEP_UP_ATTEMPT_TTL_SECONDS = 600;

/**
 * Name of the attempt cookie. `removeSessionItem` deletes every cookie whose name starts with
 * the prefix and an item key, so this name must not start with any of those (for example
 * `kinde-state`). It does start with the prefix itself, so signing out clears it.
 */
export const getStepUpAttemptCookieName = () => `${storageSettings.keyPrefix}step-up-attempt`;

/** A step-up in progress, kept so the callback knows what to check and `protect()` can't loop. */
export type StepUpAttempt = {
  returnTo: string;
  acr?: AcrValue;
  maxAge?: number;
  /** Started by `protect()`, not by the user. */
  auto: boolean;
  fallback: string;
  /** Seconds since the epoch. */
  startedAt: number;
};

const nowSeconds = () => Math.floor(Date.now() / 1000);

const parseAttempt = (raw: string): StepUpAttempt | null => {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const { returnTo, acr, maxAge, auto, fallback, startedAt } = value as Record<string, unknown>;
  if (typeof returnTo !== 'string' || typeof fallback !== 'string' || typeof auto !== 'boolean') return null;
  if (typeof startedAt !== 'number' || !Number.isSafeInteger(startedAt)) return null;
  if (acr !== undefined && !isAcrValue(acr)) return null;
  if (maxAge !== undefined && !isMaxAge(maxAge)) return null;
  if (acr === undefined && maxAge === undefined) return null;
  return { returnTo, acr, maxAge, auto, fallback, startedAt };
};

/** The attempt stored in this request's cookies, unless it is malformed or has expired. */
export const readStepUpAttempt = (): StepUpAttempt | null => {
  const raw = getCookie(getStepUpAttemptCookieName());
  if (!raw) return null;
  const attempt = parseAttempt(raw);
  if (!attempt) return null;
  const age = nowSeconds() - attempt.startedAt;
  if (age >= STEP_UP_ATTEMPT_TTL_SECONDS || age < -STEP_UP_CLOCK_SKEW_SECONDS) return null;
  return attempt;
};

export const writeStepUpAttempt = (attempt: StepUpAttempt): void => {
  setCookie(getStepUpAttemptCookieName(), JSON.stringify(attempt), {
    ...getSessionCookieOptions(),
    maxAge: STEP_UP_ATTEMPT_TTL_SECONDS,
  });
};

export const deleteStepUpAttempt = (): void => {
  deleteCookie(getStepUpAttemptCookieName(), getSessionCookieOptions());
};

/** Whether `attempt` was for the same page and the same requirement. */
export const isSameStepUpAttempt = (
  attempt: StepUpAttempt,
  other: { returnTo: string; acr?: AcrValue; maxAge?: number },
): boolean => attempt.returnTo === other.returnTo && attempt.acr === other.acr && attempt.maxAge === other.maxAge;
