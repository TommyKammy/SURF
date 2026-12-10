import worker from '../dist/index.js';

// 測定専用ラッパー。通常の dist Worker をそのまま呼び、リクエスト単位で
// env.DB の prepare/bind/withSession/all/run/first/batch だけを薄く包む。
// SQL本文とバインド値は保存・出力しない。
const METRICS_PATH = '/__surf_bench/metrics';
const REQUEST_HEADER = 'x-surf-bench-request';
const INNER = Symbol('surf.bench.inner');
const pending = new Map();

class Metrics {
  constructor() {
    this.statements = 0;
    this.rowsRead = 0;
    this.missing = 0;
    this.reason = null;
  }

  unsupported(reason) {
    if (this.reason === null) this.reason = reason;
  }

  addRows(result) {
    const rows = result?.meta?.rows_read;
    if (typeof rows === 'number' && Number.isFinite(rows) && rows >= 0) {
      this.rowsRead += rows;
      return;
    }
    this.missing += 1;
    this.unsupported('missing_meta_rows_read');
  }

  addResult(result) {
    this.statements += 1;
    this.addRows(result);
  }

  addBatch(results, expected) {
    this.statements += expected;
    if (results.length !== expected) this.unsupported('batch_result_count_mismatch');
    for (const result of results) this.addRows(result);
  }

  snapshot() {
    if (this.reason !== null) {
      return {
        supported: false,
        statements: this.statements,
        rows_read: null,
        reason: this.reason,
        missing_meta: this.missing,
      };
    }
    return { supported: true, statements: this.statements, rows_read: this.rowsRead };
  }
}

function wrapStatement(statement, metrics) {
  return {
    bind(...values) {
      return wrapStatement(statement.bind(...values), metrics);
    },
    async first(column) {
      // D1 の first() は行だけを返し meta を持たないため、同じ SQL を all() で
      // 1回だけ実行し、先頭行を返す。SQL と結果は元の first() と意味等価。
      const result = await statement.all();
      metrics.addResult(result);
      const row = result.results[0] ?? null;
      return row !== null && typeof column === 'string' ? row[column] : row;
    },
    async run(...args) {
      const result = await statement.run(...args);
      metrics.addResult(result);
      return result;
    },
    async all(...args) {
      const result = await statement.all(...args);
      metrics.addResult(result);
      return result;
    },
    async raw(options) {
      // 通常のリクエスト経路では未使用。meta が取れないため実測不能として扱う。
      metrics.statements += 1;
      metrics.unsupported('raw_without_meta');
      return statement.raw(options);
    },
    [INNER]: () => statement,
  };
}

function unwrap(statement) {
  const get = statement?.[INNER];
  if (typeof get !== 'function') throw new Error('BENCH_INTERNAL: unexpected prepared statement');
  return get();
}

function wrapSession(session, metrics) {
  return {
    prepare(sql) {
      return wrapStatement(session.prepare(sql), metrics);
    },
    async batch(statements) {
      const results = await session.batch(statements.map(unwrap));
      metrics.addBatch(results, statements.length);
      return results;
    },
    getBookmark() {
      return session.getBookmark();
    },
  };
}

function wrapDatabase(database, metrics) {
  return {
    prepare(sql) {
      return wrapStatement(database.prepare(sql), metrics);
    },
    async batch(statements) {
      const results = await database.batch(statements.map(unwrap));
      metrics.addBatch(results, statements.length);
      return results;
    },
    withSession(constraint) {
      return wrapSession(database.withSession(constraint), metrics);
    },
    exec(sql) {
      // 通常のリクエスト経路では未使用。meta が取れないため実測不能として扱う。
      metrics.unsupported('exec_without_meta');
      return database.exec(sql);
    },
    dump() {
      return database.dump();
    },
  };
}

function wrapEnv(env, metrics) {
  return new Proxy(env, {
    get(target, property) {
      if (property === 'DB') return wrapDatabase(target.DB, metrics);
      return Reflect.get(target, property, target);
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === METRICS_PATH) {
      const id = url.searchParams.get('id');
      const metrics = id === null ? undefined : pending.get(id);
      if (metrics === undefined) return Response.json({ error: 'METRICS_NOT_FOUND' }, { status: 404 });
      pending.delete(id);
      return Response.json(metrics);
    }

    const id = request.headers.get(REQUEST_HEADER);
    if (id === null) return worker.fetch(request, env);

    const metrics = new Metrics();
    try {
      // 応答本文・ヘッダは変更せず、通常の Worker の応答をそのまま返す。
      return await worker.fetch(request, wrapEnv(env, metrics));
    } finally {
      pending.set(id, metrics.snapshot());
    }
  },
};
