import { hasAuthenticationContext } from '@kinde/tsr/server';
import { createFileRoute } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';

const createPayout = createServerFn({ method: 'POST' }).handler(async () => {
  if (!(await hasAuthenticationContext({ acr: 'mfa', maxAge: 300 }))) {
    throw new Error('Step-up required');
  }
  return 'ok';
});

export const Route = createFileRoute('/payout')({
  component: () => (
    <button type="button" onClick={() => createPayout()}>
      Pay
    </button>
  ),
});
