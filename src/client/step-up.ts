import { StepUpRequiredError, stepUpRequiredFromResponse } from '@kinde/js-utils';
import type { StepUpParams } from '@kinde-oss/kinde-auth-react';
import { KindeConfig } from '../config';
import { assertStepUpRequirement, isAcrValue, STEP_UP_ERROR_PARAM } from '../step-up/params';
import { buildStepUpUrl } from '../step-up/url';
import { navigateToUrl } from './navigate';

type ChallengeInput = Parameters<typeof stepUpRequiredFromResponse>[0] | StepUpRequiredError;

const currentPath = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;

// kinde-auth-react bundles its own copy of js-utils, so its StepUpRequiredError fails instanceof.
const isStepUpRequiredError = (value: unknown): value is StepUpRequiredError =>
  value instanceof StepUpRequiredError || (value instanceof Error && value.name === 'StepUpRequiredError');

/**
 * Replaces `stepUp` from kinde-auth-react, which keeps `state` and the PKCE verifier in browser
 * memory. This SDK's callback runs on the server and reads cookies, so go through the step-up
 * route instead. Only `acr`, `maxAge`, `returnTo` and `orgCode` are used.
 */
export const navigateToStepUp = async (options: StepUpParams): Promise<void> => {
  const { acr, maxAge, returnTo, orgCode } = options ?? {};
  assertStepUpRequirement({ acr, maxAge });
  navigateToUrl(buildStepUpUrl(KindeConfig.stepUpUrl, { acr, maxAge, returnTo: returnTo ?? currentPath(), orgCode }));
};

/**
 * Replaces `handleStepUpChallenge` from kinde-auth-react. Starts a step-up for an RFC 9470
 * challenge and resolves `true`. Resolves `false`, and does nothing, for any other response, for
 * a challenge that names no `acr` or `max_age` this SDK understands, and when the page already
 * shows a `step_up_error`, because asking again would loop.
 */
export const handleStepUpChallenge = async (
  challenge: ChallengeInput,
  options?: Omit<StepUpParams, 'acr' | 'maxAge'>,
): Promise<boolean> => {
  const required = isStepUpRequiredError(challenge) ? challenge : stepUpRequiredFromResponse(challenge);
  if (!required) return false;

  const acr = isAcrValue(required.acr) ? required.acr : undefined;
  const maxAge = required.maxAge ?? undefined;
  if (acr === undefined && maxAge === undefined) return false;
  if (new URLSearchParams(window.location.search).has(STEP_UP_ERROR_PARAM)) return false;

  await navigateToStepUp({ ...options, acr, maxAge });
  return true;
};
