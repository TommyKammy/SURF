import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const PINNED_REVISION = '4f3e1981aa61fb4522462a0e99b44860e8bb704e';
const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(
  process.argv[2] ?? process.env.TIMELINEKIT_SOURCE ?? '/tmp/TimelineKit',
);
const output = resolve(here, '../../public/vendor/timelinekit/timelinekit.js');

const revision = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], {
  encoding: 'utf8',
}).trim();
if (revision !== PINNED_REVISION && process.env.ALLOW_OTHER_TIMELINEKIT_REVISION !== '1') {
  throw new Error(
    `TimelineKit revision ${revision} is not the pinned ${PINNED_REVISION}; ` +
      'set ALLOW_OTHER_TIMELINEKIT_REVISION=1 only for an intentional review build.',
  );
}

const scratch = await mkdtemp(join(tmpdir(), 'timelinekit-build-'));
try {
  const entry = join(scratch, 'entry.ts');
  await writeFile(
    entry,
    [
      `export { createTimeline } from ${JSON.stringify(join(source, 'packages/element/src/index.ts'))};`,
      `export { ja } from ${JSON.stringify(join(source, 'packages/element/src/locales/ja.ts'))};`,
      '',
    ].join('\n'),
  );
  await mkdir(dirname(output), { recursive: true });
  await build({
    entryPoints: [entry],
    outfile: output,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    charset: 'utf8',
    treeShaking: true,
    legalComments: 'none',
    alias: {
      '@timelinekit/core': join(source, 'packages/core/src/index.ts'),
      '@timelinekit/core/controller/activity-summary': join(source, 'packages/core/src/controller/activity-summary.ts'),
      '@timelinekit/core/controller/bookmark': join(source, 'packages/core/src/controller/bookmark.ts'),
      '@timelinekit/core/controller/history': join(source, 'packages/core/src/controller/history.ts'),
      '@timelinekit/core/controller': join(source, 'packages/core/src/controller/index.ts'),
    },
  });
  const bytes = await readFile(output);
  console.log(`built ${output}`);
  console.log(`bytes ${bytes.byteLength}`);
  console.log(`sha256 ${createHash('sha256').update(bytes).digest('hex')}`);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
