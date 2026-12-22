import { createServerFn } from '@tanstack/react-start';
import { KindeConfig } from '../../config';
import { meetsStepUpRequirement } from '../../step-up/context';
import { isAcrValue, isMaxAge, type StepUpRequirement } from '../../step-up/params';

type CheckStepUpInput = { idToken: string; accessToken: string; requirement: StepUpRequirement };

const validateInput = (input: unknown): CheckStepUpInput => {
  const { idToken, accessToken, requirement } = (input ?? {}) as Record<string, unknown>;
  const { acr, maxAge } = (requirement ?? {}) as Record<string, unknown>;
  if (typeof idToken !== 'string' || typeof accessToken !== 'string') throw new Error('[Kinde] tokens are required');
  if (acr !== undefined && !isAcrValue(acr)) throw new Error('[Kinde] invalid acr');
  if (maxAge !== undefined && !isMaxAge(maxAge)) throw new Error('[Kinde] invalid maxAge');
  return { idToken, accessToken, requirement: { acr, maxAge } };
};

/**
 * Checks tokens against a step-up requirement on the server, even when protect() runs in the
 * browser, so the result uses the same clock and discovery check as the callback. The tokens
 * come from getSession, which has verified them.
 */
export const checkStepUpRequirement = createServerFn({ method: 'POST' })
  .inputValidator(validateInput)
  .handler(({ data }) => meetsStepUpRequirement({ ...data, issuerUrl: KindeConfig.env.KINDE_ISSUER_URL }));
