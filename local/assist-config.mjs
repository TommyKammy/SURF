import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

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
  return {
    enabled: setting('SURF_ASSIST_EXTERNAL') === '1',
    openai: setting('OPENAI_API_KEY'),
    'opencode-go': setting('OPENCODE_GO_API_KEY'),
  };
}
