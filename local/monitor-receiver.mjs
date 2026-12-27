#!/usr/bin/env node
// Local receiver for monitoring tests. Listens only on 127.0.0.1 and writes
// each received request body with its receive time as one JSONL line.
import { open } from 'node:fs/promises';
import { createServer } from 'node:http';

const MAX_BODY_BYTES = 64 * 1024;

function parseArgs(argv) {
  let port = null;
  let out = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--port' || arg === '--out') {
      const value = argv[++index];
      if (value === undefined) throw new Error(`${arg} の値がありません。`);
      if (arg === '--port') port = value;
      else out = value;
    } else if (arg.startsWith('--port=')) {
      port = arg.slice('--port='.length);
    } else if (arg.startsWith('--out=')) {
      out = arg.slice('--out='.length);
    } else {
      throw new Error(`不明な引数です: ${arg}`);
    }
  }
  if (port === null || out === null) throw new Error('--port と --out を指定してください。');
  const portNumber = Number(port);
  if (!Number.isInteger(portNumber) || portNumber < 0 || portNumber > 65535) {
    throw new Error('--port は 0〜65535 の整数で指定してください。');
  }
  if (typeof out !== 'string' || !out) throw new Error('--out を指定してください。');
  return { port: portNumber, out };
}

function usage() {
  console.log(`監視通知の試験用受け口
  node local/monitor-receiver.mjs --port <n> --out <新しい JSONL ファイル>
  127.0.0.1 だけで待ち受け、受けた時刻と本文を1行ずつ残します。`);
}

async function run() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return;
  }
  const handle = await open(options.out, 'wx', 0o600);
  await handle.chmod(0o600);
  let chain = Promise.resolve();
  let closed = false;
  const append = (entry) => {
    chain = chain.then(async () => {
      if (closed) return;
      await handle.write(JSON.stringify(entry) + '\n', null, 'utf8');
    });
    return chain;
  };

  const server = createServer((request, response) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    request.on('data', (chunk) => {
      if (tooLarge) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', async () => {
      if (request.method !== 'POST') {
        response.writeHead(405, { 'content-type': 'application/json', connection: 'close' });
        response.end(JSON.stringify({ ok: false }));
        return;
      }
      if (tooLarge) {
        response.writeHead(413, { 'content-type': 'application/json', connection: 'close' });
        response.end(JSON.stringify({ ok: false }));
        return;
      }
      const text = Buffer.concat(chunks).toString('utf8');
      let body = text;
      try {
        body = JSON.parse(text);
      } catch {
        // Keep the raw text as the received body when it is not JSON.
      }
      try {
        await append({ at: new Date().toISOString(), body });
        response.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
        response.end(JSON.stringify({ ok: true }));
      } catch {
        response.writeHead(500, { 'content-type': 'application/json', connection: 'close' });
        response.end(JSON.stringify({ ok: false }));
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  console.log(`monitor receiver http://127.0.0.1:${address.port}`);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await new Promise((resolve) => server.close(resolve));
    await chain.catch(() => {});
    closed = true;
    await handle.close().catch(() => {});
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
