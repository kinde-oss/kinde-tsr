import { kindeAuthHandler } from '@kinde/tsr/server';
import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/auth/$')({
  server: { handlers: { GET: ({ request }) => kindeAuthHandler(request) } },
});
