import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function buildRaceWorker(t) {
  const dir = await mkdtemp(join(tmpdir(), 'surf-authz-race-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const outfile = join(dir, 'worker.mjs');
  await build({
    stdin: {
      resolveDir: join(root, 'src'),
      contents: `
        import worker from './index.ts';

        function wrapStatement(statement, sql) {
          return {
            inner: statement,
            sql,
            bind(...args) { return wrapStatement(statement.bind(...args), sql); },
            first(...args) { return statement.first(...args); },
            all(...args) { return statement.all(...args); },
            run(...args) { return statement.run(...args); },
            raw(...args) { return statement.raw(...args); },
          };
        }
        function unwrap(statement) {
          return statement && statement.inner ? statement.inner : statement;
        }
        function isCommitBatch(statements) {
          return statements.some((entry) => typeof entry?.sql === 'string'
            && entry.sql.trimStart().startsWith('INSERT INTO operations'));
        }
        export default {
          fetch(request, env, execution) {
            const bumpUser = request.headers.get('x-surf-test-after-save') ?? '';
            const wrapSession = (session) => ({
              prepare(sql) { return wrapStatement(session.prepare(sql), sql); },
              async batch(statements) {
                const results = await session.batch(statements.map(unwrap));
                if (bumpUser && isCommitBatch(statements)) {
                  await session.prepare('UPDATE users SET authz_version = authz_version + 1 WHERE id = ?')
                    .bind(bumpUser).run();
                }
                return results;
              },
              getBookmark() { return session.getBookmark(); },
            });
            const DB = {
              prepare(sql) { return wrapStatement(env.DB.prepare(sql), sql); },
              async batch(statements) { return env.DB.batch(statements.map(unwrap)); },
              withSession(mode) { return wrapSession(env.DB.withSession(mode)); },
            };
            return worker.fetch(request, { ...env, DB }, execution);
          },
        };
      `,
    },
    outfile,
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2023',
    absWorkingDir: root,
    logLevel: 'silent',
  });
  return { modules: [{ type: 'ESModule', path: outfile }], modulesRoot: dir };
}
