import { createServerFn } from '@tanstack/react-start';
import { KindeConfig } from '../../config';
import { meetsStepUpRequirement } from '../../step-up/context';
import { isAcrValue, isMaxAge, type StepUpRequirement } from '../../step-up/params';

export type CheckStepUpInput = { idToken: string; accessToken: string; requirement: StepUpRequirement };

const validateInput = (input: unknown): CheckStepUpInput => {
  const { idToken, accessToken, requirement } = (input ?? {}) as Record<string, unknown>;
  const { acr, maxAge } = (requirement ?? {}) as Record<string, unknown>;
  if (typeof idToken !== 'string' || typeof accessToken !== 'string') throw new Error('[Kinde] tokens are required');
  if (acr !== undefined && !isAcrValue(acr)) throw new Error('[Kinde] invalid acr');
  if (maxAge !== undefined && !isMaxAge(maxAge)) throw new Error('[Kinde] invalid maxAge');
  return { idToken, accessToken, requirement: { acr, maxAge } };
};

/** Validates what the browser sent and checks it. Runs on the server. */
export const runStepUpCheck = async (input: unknown): Promise<boolean> =>
  meetsStepUpRequirement({ ...validateInput(input), issuerUrl: KindeConfig.env.KINDE_ISSUER_URL });

// No validator method: TanStack Start 1.167 only has `inputValidator` and 1.170.36+ only has
// `validator`, while every version passes `data` to the handler unchanged when neither is set.
// So the input is validated inside the handler instead.
const checkStepUpRequirementFn = createServerFn({ method: 'POST' }).handler(({ data }) => runStepUpCheck(data));

/**
 * Checks tokens against a step-up requirement on the server, even when protect() runs in the
 * browser, so the result uses the same clock and discovery check as the callback. The tokens
 * come from getSession, which has verified them.
 */
export const checkStepUpRequirement = (input: CheckStepUpInput): Promise<boolean> =>
  (checkStepUpRequirementFn as unknown as (options: { data: CheckStepUpInput }) => Promise<boolean>)({ data: input });
