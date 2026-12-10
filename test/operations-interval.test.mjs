import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('../local/delivery-runner.mjs', import.meta.url));

test('direct delivery runner help advertises the 60000 ms default and override', () => {
  const help = spawnSync(process.execPath, [runner, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--interval\s+連続実行の間隔ミリ秒 \(既定 60000\)/);
  assert.doesNotMatch(help.stdout, /既定 5000/);
});
