// Fails when server-only SDK code reaches the browser bundle.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SERVER_ONLY = ['createRemoteJWKSet', '/.well-known/jwks', 'step-up-attempt', 'No StartEvent found'];

const files = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith('.js') ? [join(dir, entry.name)] : [],
  );

const leaks = files('dist/client').flatMap((file) => {
  const code = readFileSync(file, 'utf8');
  return SERVER_ONLY.filter((marker) => code.includes(marker)).map((marker) => `${file}: ${marker}`);
});

if (leaks.length) {
  console.error(`Server-only code in the browser bundle:\n${leaks.join('\n')}`);
  process.exit(1);
}
console.log('No server-only code in the browser bundle.');
