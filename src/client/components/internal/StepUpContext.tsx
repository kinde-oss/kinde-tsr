import { KindeContext } from '@kinde-oss/kinde-auth-react';
import { type ReactNode, useContext, useMemo } from 'react';
import { handleStepUpChallenge, navigateToStepUp } from '../../step-up';

// kinde-auth-react's stepUp keeps state and the PKCE verifier in browser memory, but this SDK's
// callback runs on the server and reads cookies. Route both step-up methods through the server
// step-up route and leave every other method as it is.
export const StepUpContext = ({ children }: { children: ReactNode }) => {
  const context = useContext(KindeContext);
  const value = useMemo(
    () => (context ? { ...context, stepUp: navigateToStepUp, handleStepUpChallenge } : context),
    [context],
  );
  return <KindeContext.Provider value={value}>{children}</KindeContext.Provider>;
};
