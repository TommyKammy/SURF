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

        function wrapStatement(statement, sql, afterRun) {
          return {
            inner: statement,
            sql,
            bind(...args) { return wrapStatement(statement.bind(...args), sql, afterRun); },
            first(...args) { return statement.first(...args); },
            all(...args) { return statement.all(...args); },
            run(...args) {
              if (!afterRun) return statement.run(...args);
              return statement.run(...args).then(async (result) => {
                await afterRun(result);
                return result;
              });
            },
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
        function isGroupAssignBatch(statements) {
          return statements.some((entry) => typeof entry?.sql === 'string'
            && entry.sql.includes('INSERT INTO memberships'));
        }
        function isClaimSql(sql) {
          return typeof sql === 'string' && sql.includes("UPDATE integration_jobs SET state = 'running'");
        }
        async function bumpUserVersion(session, userId) {
          await session.prepare('UPDATE users SET authz_version = authz_version + 1 WHERE id = ?')
            .bind(userId).run();
        }
        export default {
          fetch(request, env, execution) {
            const bumpUser = request.headers.get('x-surf-test-after-save') ?? '';
            const bumpAfterClaim = request.headers.get('x-surf-test-after-claim') ?? '';
            const bumpAfterGroupAssign = request.headers.get('x-surf-test-after-group-assign') ?? '';
            const deletedSession = request.headers.get('x-surf-test-delete-session') ?? '';
            let claimBumped = false;
            const wrapSession = (session) => ({
              prepare(sql) {
                const afterRun = bumpAfterClaim && isClaimSql(sql)
                  ? async (result) => {
                    if (!claimBumped && result?.meta?.changes === 1) {
                      claimBumped = true;
                      await bumpUserVersion(session, bumpAfterClaim);
                    }
                  }
                  : undefined;
                return wrapStatement(session.prepare(sql), sql, afterRun);
              },
              async batch(statements) {
                const results = await session.batch(statements.map(unwrap));
                if (isCommitBatch(statements)) {
                  if (bumpUser) await bumpUserVersion(session, bumpUser);
                  if (deletedSession) {
                    await session.prepare('DELETE FROM local_sessions WHERE token = ?')
                      .bind(deletedSession).run();
                  }
                }
                if (bumpAfterGroupAssign && isGroupAssignBatch(statements)) {
                  await bumpUserVersion(session, bumpAfterGroupAssign);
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
