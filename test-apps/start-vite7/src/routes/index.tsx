import { StepUpLink } from '@kinde/tsr';
import { protect } from '@kinde/tsr/server';
import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/')({
  beforeLoad: () => protect({ acr: 'mfa' }),
  component: () => <StepUpLink acr="mfa">Verify</StepUpLink>,
});
