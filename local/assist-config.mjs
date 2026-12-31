import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { WeakSecretError, weakSecret } from '../src/secrets.ts';

// Read only the trial's own keys. Do not import arbitrary env-file settings
// into the process or the operations runner.
export function assistConfig() {
  let local = {};
  try {
    local = parseEnv(readFileSync(new URL('../.env.local', import.meta.url), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const setting = key => (process.env[key] ?? local[key] ?? '').trim();
  const config = {
    enabled: setting('SURF_ASSIST_EXTERNAL') === '1',
    openai: setting('OPENAI_API_KEY'),
    'opencode-go': setting('OPENCODE_GO_API_KEY'),
  };
  if (process.env.SURF_ENVIRONMENT !== 'development') {
    const weak = [];
    if (config.openai && weakSecret(config.openai)) weak.push('OPENAI_API_KEY');
    if (config['opencode-go'] && weakSecret(config['opencode-go'])) weak.push('OPENCODE_GO_API_KEY');
    if (weak.length) throw new WeakSecretError(weak);
  }
  return config;
}
