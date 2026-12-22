import {
  exchangeAuthCode,
  LoginRequiredError,
  readStepUpState,
  StorageKeys,
  UnmetAuthenticationRequirementsError,
} from '@kinde/js-utils';
import { jwtDecoder } from '@kinde/jwt-decoder';
import { redirect } from '@tanstack/react-router';
import { KindeConfig } from '../../config';
import { kindeLog } from '../../logger';
import type { KindeRouteHandler } from '../../server/types';
import { meetsStepUpRequirement } from '../../step-up/context';
import type { StepUpRequirement } from '../../step-up/params';
import { toSameOriginPath, toSiteUrl } from '../../step-up/url';
import { deleteStepUpAttempt, readStepUpAttempt } from '../step-up-attempt';
import { countSessionCookieChunks, deleteSessionCookieChunks, type TanstackStore, verifyToken } from '../store';
import { stepUpErrorRedirect } from './step-up';

const SESSION_TOKENS = [StorageKeys.accessToken, StorageKeys.idToken, StorageKeys.refreshToken] as const;
// Chunks cleared past the restored ones when what exchangeAuthCode wrote isn't known.
const UNKNOWN_EXTRA_CHUNKS = 8;
type SessionTokens = Record<(typeof SESSION_TOKENS)[number], string | null>;

type StepUpCallback = {
  returnTo: string;
  fallback: string;
  auto: boolean;
  /** Null when nothing says what was asked for, which fails the step-up. */
  requirement: StepUpRequirement | null;
  startedAt?: number;
  previous: SessionTokens;
};

const isStepUpError = (error: unknown): error is UnmetAuthenticationRequirementsError | LoginRequiredError =>
  error instanceof UnmetAuthenticationRequirementsError || error instanceof LoginRequiredError;

const exchange = (urlParams: URLSearchParams) =>
  exchangeAuthCode({
    urlParams,
    clientId: KindeConfig.env.KINDE_CLIENT_ID,
    domain: KindeConfig.env.KINDE_ISSUER_URL,
    redirectURL: KindeConfig.callbackUrl,
    clientSecret: KindeConfig.env.KINDE_CLIENT_SECRET,
    autoRefresh: false,
  });

// What js-utils remembered when it built the authorization URL. It sends only what the
// environment supports, so this is a fallback for when the attempt cookie is gone.
const requirementFromSession = (storedAcr: string | null, storedMaxAge: string | null): StepUpRequirement | null => {
  const acrValues = storedAcr?.toLowerCase().split(/\s+/) ?? [];
  const acr = acrValues.includes('phr') ? 'phr' : acrValues.includes('mfa') ? 'mfa' : undefined;
  const maxAge = storedMaxAge && /^\d+$/.test(storedMaxAge) ? Number(storedMaxAge) : undefined;
  return acr === undefined && maxAge === undefined ? null : { acr, maxAge };
};

/**
 * Reads what a step-up callback needs before `exchangeAuthCode` clears it. Returns null for a
 * plain sign-in: it is a step-up only when `state` carries a returnTo and matches the stored state.
 */
const readStepUpCallback = async (
  urlParams: URLSearchParams,
  session: TanstackStore,
): Promise<StepUpCallback | null> => {
  const state = urlParams.get('state');
  if (!state) return null;
  const stateReturnTo = readStepUpState(state).returnTo;
  if (!stateReturnTo || state !== (await session.getUnverifiedSessionItem(StorageKeys.state))) return null;

  const [storedAcr, storedMaxAge, accessToken, idToken, refreshToken] = await Promise.all([
    session.getUnverifiedSessionItem(StorageKeys.stepUpAcr),
    session.getUnverifiedSessionItem(StorageKeys.stepUpMaxAge),
    ...SESSION_TOKENS.map((key) => session.getUnverifiedSessionItem(key)),
  ]);
  const previous = { accessToken, idToken, refreshToken } as SessionTokens;

  const returnTo = toSameOriginPath(stateReturnTo, KindeConfig.env.KINDE_SITE_URL);
  const attempt = readStepUpAttempt();
  if (attempt && attempt.returnTo === returnTo) {
    return {
      returnTo,
      fallback: attempt.fallback,
      auto: attempt.auto,
      requirement: { acr: attempt.acr, maxAge: attempt.maxAge },
      startedAt: attempt.startedAt,
      previous,
    };
  }
  return {
    returnTo,
    fallback: '/',
    auto: false,
    requirement: requirementFromSession(storedAcr, storedMaxAge),
    previous,
  };
};

const subject = (token: string | null | undefined): string | null => {
  if (!token) return null;
  try {
    const sub = jwtDecoder(token)?.sub;
    return typeof sub === 'string' ? sub : null;
  } catch {
    return null;
  }
};

/** Why the new tokens can't replace the session, or null when they can. */
const rejectStepUpTokens = async (stepUp: StepUpCallback, tokens: SessionTokens): Promise<string | null> => {
  const { accessToken, idToken } = tokens;
  if (!accessToken || !idToken) return 'tokens missing';

  const statuses = await Promise.all([
    verifyToken(accessToken, StorageKeys.accessToken),
    verifyToken(idToken, StorageKeys.idToken),
  ]);
  if (statuses.some((status) => status !== 'valid')) return `tokens ${statuses.join(', ')}`;

  const previousSubject = subject(stepUp.previous.idToken);
  if (stepUp.previous.idToken && previousSubject !== subject(idToken)) return 'different user';

  if (!stepUp.requirement) return 'requirement unknown';
  const met = await meetsStepUpRequirement({
    idToken,
    accessToken,
    requirement: stepUp.requirement,
    issuerUrl: KindeConfig.env.KINDE_ISSUER_URL,
    startedAt: stepUp.startedAt,
  });
  return met ? null : 'requirement unmet';
};

/**
 * Puts the previous session back after `exchangeAuthCode` saved tokens that were rejected.
 * Cookies set in this response can't be read back, so `written` says what is there now. A
 * rejected token with more chunks than the previous one leaves chunks that `setSessionItem`
 * doesn't know about, and those would corrupt the restored token, so delete them explicitly.
 */
const restoreSession = async (session: TanstackStore, previous: SessionTokens, written: Partial<SessionTokens>) => {
  for (const key of SESSION_TOKENS) {
    const previousValue = previous[key];
    if (previousValue) {
      await session.setSessionItem(key, previousValue);
    } else {
      await session.removeSessionItem(key);
    }
    const kept = countSessionCookieChunks(previousValue);
    const writtenChunks = key in written ? countSessionCookieChunks(written[key]) : kept + UNKNOWN_EXTRA_CHUNKS;
    deleteSessionCookieChunks(key, kept, writtenChunks);
  }
};

const stepUpCallback = async (urlParams: URLSearchParams, session: TanstackStore, stepUp: StepUpCallback) => {
  let result: Awaited<ReturnType<typeof exchange>>;
  try {
    result = await exchange(urlParams);
  } catch (error) {
    // Kinde answered without new tokens, so the session is untouched.
    if (isStepUpError(error)) {
      kindeLog.info(`callbackHandler: step-up ended with ${error.error}`);
      return stepUpErrorRedirect(stepUp, error.error);
    }
    throw error;
  }

  if (!result.success) {
    // exchangeAuthCode can save tokens before reporting a failure, so put the session back.
    kindeLog.error('callbackHandler: step-up code exchange failed');
    await restoreSession(session, stepUp.previous, {});
    return stepUpErrorRedirect(stepUp, 'unmet');
  }

  const tokens: SessionTokens = {
    accessToken: result.accessToken ?? null,
    idToken: result.idToken ?? null,
    refreshToken: result.refreshToken ?? null,
  };
  const reason = await rejectStepUpTokens(stepUp, tokens);
  if (reason) {
    kindeLog.info(`callbackHandler: step-up rejected (${reason}), restoring the previous session`);
    await restoreSession(session, stepUp.previous, tokens);
    // The attempt cookie stays, so protect() goes to the fallback instead of asking again.
    return stepUpErrorRedirect(stepUp, 'unmet');
  }

  deleteStepUpAttempt();
  throw redirect({ href: toSiteUrl(stepUp.returnTo, KindeConfig.env.KINDE_SITE_URL) });
};

export const callbackHandler: KindeRouteHandler = async (request, session) => {
  kindeLog.info('callbackHandler: firing');
  const urlParams = new URL(request.url).searchParams;

  const stepUp = await readStepUpCallback(urlParams, session);
  if (stepUp) {
    return stepUpCallback(urlParams, session, stepUp);
  }

  let exchangeResult: Awaited<ReturnType<typeof exchange>>;
  try {
    exchangeResult = await exchange(urlParams);
  } catch (error) {
    if (!isStepUpError(error)) throw error;
    exchangeResult = { success: false, error: error.error };
  }

  if (!exchangeResult.success) {
    kindeLog.error('callbackHandler encountered an error while exchanging auth code');
    throw redirect({
      href: KindeConfig.postLogoutRedirectUrl,
    });
  }

  throw redirect({
    href: KindeConfig.postLoginRedirectUrl,
  });
};
