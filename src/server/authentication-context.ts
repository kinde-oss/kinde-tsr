import {
  type AuthenticationContext,
  type AuthenticationContextRequirement,
  hasAuthenticationContext as hasContext,
  StorageKeys,
} from '@kinde/js-utils';
import { createServerOnlyFn } from '@tanstack/react-start';
import { KindeConfig } from '../config';
import { meetsStepUpRequirement } from '../step-up/context';
import { assertStepUpRequirement } from '../step-up/params';
import { getServerSession } from './session';

// The Start compiler removes this body from the browser build, with the server code it imports.
const sessionMeetsRequirement = createServerOnlyFn(
  async (requirement: AuthenticationContextRequirement, domain: string | undefined, now: number | undefined) => {
    assertStepUpRequirement(requirement);
    // Also sets up the cookie store, so this works even as the first thing a server process runs.
    const session = getServerSession();
    const [idToken, accessToken] = (await Promise.all([
      session.getSessionItem(StorageKeys.idToken),
      session.getSessionItem(StorageKeys.accessToken),
    ])) as [string | null, string | null];
    if (!accessToken) return false;
    return meetsStepUpRequirement({
      idToken,
      accessToken,
      requirement,
      issuerUrl: domain ?? KindeConfig.env.KINDE_ISSUER_URL,
      now,
    });
  },
);

const isContext = (value: unknown): value is AuthenticationContext =>
  typeof value === 'object' && value !== null && ('authTime' in value || 'amr' in value);

/**
 * Whether a context meets a requirement: the same as `hasAuthenticationContext` from js-utils.
 */
export function hasAuthenticationContext(
  ctx: AuthenticationContext,
  requirement: AuthenticationContextRequirement,
  now?: number,
): boolean;
/**
 * Server only. Whether the current session meets `requirement`, checked like `protect()` does:
 * tokens that are verified now, ID and access tokens of the same user, and 30 seconds of clock
 * skew. Unlike js-utils, `domain` defaults to `KINDE_ISSUER_URL`, and an invalid requirement throws.
 */
export function hasAuthenticationContext(
  requirement: AuthenticationContextRequirement,
  domain?: string,
  now?: number,
): Promise<boolean>;
export function hasAuthenticationContext(
  first: AuthenticationContext | AuthenticationContextRequirement,
  second?: AuthenticationContextRequirement | string,
  now?: number,
): boolean | Promise<boolean> {
  if (isContext(first)) {
    return hasContext(first, second as AuthenticationContextRequirement, now);
  }
  return sessionMeetsRequirement(first, second as string | undefined, now);
}
