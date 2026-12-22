import type { AcrValue } from '@kinde/js-utils';
import { useLocation } from '@tanstack/react-router';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { KindeConfig } from '../../config';
import { buildStepUpUrl } from '../../step-up/url';

export type StepUpLinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'children'> & {
  children: ReactNode;
  /** Authentication context to require: `mfa`, or `phr` (a passkey). */
  acr?: AcrValue;
  /**
   * Maximum age, in seconds, of the user's last authentication. `0` asks the user to authenticate
   * again: a full sign-in on its own, or only the `acr` factor when combined with `acr`.
   */
  maxAge?: number;
  /** Same-origin path to return to after the step-up. Defaults to the current page, without its hash. */
  returnTo?: string;
};

/**
 * Link that asks the signed-in user for a stronger or more recent authentication. A plain `<a>`
 * rather than a router `Link`, so preloading can never start a step-up.
 */
export const StepUpLink = ({ children, acr, maxAge, returnTo, ...props }: StepUpLinkProps) => {
  const location = useLocation();
  // The server never sees the hash, so leave it out to render the same href on both sides.
  const currentPath = (location.publicHref ?? location.href).split('#')[0];
  const href = buildStepUpUrl(KindeConfig.stepUpUrl, { acr, maxAge, returnTo: returnTo ?? currentPath });
  return (
    <a {...props} href={href}>
      {children}
    </a>
  );
};
