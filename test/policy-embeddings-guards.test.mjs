import assert from 'node:assert/strict';
import { test } from 'node:test';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import { localEmbeddings } from '../local/policy-embeddings.mjs';

const zeros = () => Array(512).fill(0);

function oneHot(index) {
  const row = Array(512).fill(0);
  row[index] = 1;
  return row;
}

class FakeChild extends EventEmitter {
  constructor() {
    super();
    this.stdout = new PassThrough();
    this.stdin = new EventEmitter();
    this.writes = [];
    this.killed = false;
    this.stdin.write = (chunk) => {
      const texts = JSON.parse(String(chunk).trim());
      this.writes.push(texts);
      this.emit('write', texts, this.writes.length);
      return true;
    };
  }

  kill() {
    this.killed = true;
  }

  send(rows) {
    this.stdout.write(JSON.stringify(rows) + '\n');
  }
}

function respondingChild(makeRows) {
  const child = new FakeChild();
  child.on('write', (texts) => {
    const rows = makeRows(texts);
    queueMicrotask(() => {
      if (!child.killed) child.send(rows);
    });
  });
  return child;
}

function installFakeSpawn(factory) {
  const original = childProcess.spawn;
  const spawned = [];
  const waiters = [];
  childProcess.spawn = (...args) => {
    const child = factory(spawned.length);
    spawned.push(child);
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index];
      if (spawned.length >= waiter.count) {
        waiters.splice(index, 1);
        waiter.resolve(spawned[waiter.count - 1]);
      }
    }
    return child;
  };
  syncBuiltinESMExports();
  return {
    spawned,
    waitForSpawn(count) {
      if (spawned.length >= count) return Promise.resolve(spawned[count - 1]);
      return new Promise((resolve) => waiters.push({ count, resolve }));
    },
    restore() {
      childProcess.spawn = original;
      syncBuiltinESMExports();
    },
  };
}

function nextWrite(child, count = 1, timeoutMs = 10_000) {
  if (child.writes.length >= count) return Promise.resolve(child.writes[count - 1]);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.off('write', listener);
      reject(new Error(`timed out waiting for encoder write ${count}`));
    }, timeoutMs);
    const listener = (texts, total) => {
      if (total >= count) {
        clearTimeout(timer);
        child.off('write', listener);
        resolve(texts);
      }
    };
    child.on('write', listener);
  });
}

function jsonRequest(body) {
  return new Request('http://local/embeddings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('embedding service rejects malformed requests with 400 and no encoder activity', async () => {
  const rows = [
    ['query is not a string', { query: 123, documents: ['doc'] }],
    ['documents is not an array', { query: 'q', documents: {} }],
    ['too many documents', { query: 'q', documents: Array(97).fill('d') }],
    ['query is too long', { query: 'q'.repeat(513), documents: [] }],
    ['document is too long', { query: 'q', documents: ['d'.repeat(513)] }],
    ['document is not a string', { query: 'q', documents: [123] }],
  ];
  const fake = installFakeSpawn(() => respondingChild((texts) => texts.map(() => zeros())));
  try {
    for (const [name, body] of rows) {
      const embeddings = localEmbeddings();
      try {
        const response = await embeddings.service(jsonRequest(body));
        assert.equal(response.status, 400, name);
        assert.equal(await response.text(), '', name);
      } finally {
        embeddings.close();
      }
    }
    assert.equal(fake.spawned.length, 0, 'invalid requests do not start the encoder');
  } finally {
    fake.restore();
  }
});

test('embedding service rejects overlapping requests with 503 before reading the request', async () => {
  const child = new FakeChild();
  const fake = installFakeSpawn(() => child);
  const embeddings = localEmbeddings();
  const firstWrite = new Promise((resolve) => {
    const listener = (_texts, total) => {
      if (total === 1) {
        child.off('write', listener);
        resolve();
      }
    };
    child.on('write', listener);
  });
  const first = embeddings.service(jsonRequest({ query: 'q', documents: ['d'] }));
  await firstWrite;
  try {
    const overlapped = await embeddings.service(jsonRequest({ query: 123, documents: [] }));
    assert.equal(overlapped.status, 503);
    assert.equal(await overlapped.text(), '');
    assert.equal(child.writes.length, 1);
  } finally {
    embeddings.close();
    await first;
    fake.restore();
  }
});

test('embedding service rejects requests with 503 while encoder retry is pending', async () => {
  let spawnCount = 0;
  let firstChild;
  const fake = installFakeSpawn(() => {
    spawnCount += 1;
    if (spawnCount === 1) {
      firstChild = new FakeChild();
      firstChild.on('write', () => {
        queueMicrotask(() => {
          if (!firstChild.killed) firstChild.send([]);
        });
      });
      return firstChild;
    }
    return respondingChild((texts) => texts.map(() => zeros()));
  });
  const embeddings = localEmbeddings();
  try {
    const failed = await embeddings.service(jsonRequest({ query: 'q', documents: ['d'] }));
    assert.equal(failed.status, 503);
    assert.equal(await failed.text(), '');
    const retried = await embeddings.service(jsonRequest({ query: 'q', documents: ['d'] }));
    assert.equal(retried.status, 503);
    assert.equal(await retried.text(), '');
    assert.equal(spawnCount, 1);
  } finally {
    embeddings.close();
    fake.restore();
  }
});

test('embedding service rejects encoder output whose row count differs from the request', async () => {
  let child;
  const fake = installFakeSpawn(() => {
    child = respondingChild((texts) => [...texts.map(() => zeros()), zeros()]);
    return child;
  });
  const embeddings = localEmbeddings();
  try {
    const response = await embeddings.service(jsonRequest({ query: 'q', documents: ['d'] }));
    assert.equal(response.status, 503);
    assert.equal(await response.text(), '');
    assert.equal(child.writes.length, 1);
  } finally {
    embeddings.close();
    fake.restore();
  }
});

test('embedding service ignores lines from a replaced encoder worker', async () => {
  const fake = installFakeSpawn(() => new FakeChild());
  const embeddings = localEmbeddings();
  try {
    const first = embeddings.service(jsonRequest({ query: 'q', documents: ['d'] }));
    const firstChild = await fake.waitForSpawn(1);
    await nextWrite(firstChild, 1);
    firstChild.send([oneHot(0), oneHot(0)]);
    const firstResponse = await first;
    assert.equal(firstResponse.status, 200);
    assert.deepEqual(await firstResponse.json(), [1]);

    embeddings.close();
    const second = embeddings.service(jsonRequest({ query: 'q', documents: ['d'] }));
    const secondChild = await fake.waitForSpawn(2);
    await nextWrite(secondChild, 1);
    firstChild.send([zeros()]);
    await new Promise((resolve) => setImmediate(resolve));
    secondChild.send([oneHot(0)]);
    const secondResponse = await second;
    assert.equal(secondResponse.status, 200);
    assert.deepEqual(await secondResponse.json(), [1]);
    assert.equal(fake.spawned.length, 2, 'stale output does not start another encoder');
    assert.equal(secondChild.killed, false);
  } finally {
    embeddings.close();
    fake.restore();
  }
});

test('embedding service ignores stray encoder output after a response', async () => {
  const fake = installFakeSpawn(() => new FakeChild());
  const embeddings = localEmbeddings();
  try {
    const request = embeddings.service(jsonRequest({ query: 'q', documents: ['d'] }));
    const child = await fake.waitForSpawn(1);
    await nextWrite(child, 1);
    child.send([oneHot(0), oneHot(0)]);
    const response = await request;
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), [1]);
    child.send([zeros()]);
    await new Promise((resolve) => setImmediate(resolve));
    const respondToFollowUp = (texts, total) => {
      if (total !== 2) return;
      queueMicrotask(() => {
        if (!child.killed) child.send([oneHot(0), oneHot(0)]);
      });
    };
    child.on('write', respondToFollowUp);
    let timer;
    try {
      const followUp = embeddings.service(jsonRequest({ query: 'q2', documents: ['d2'] }));
      followUp.catch(() => {});
      const followUpResponse = await Promise.race([
        followUp,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('follow-up request did not complete')), 5000);
        }),
      ]);
      assert.equal(followUpResponse.status, 200);
      assert.deepEqual(await followUpResponse.json(), [1]);
      assert.equal(fake.spawned.length, 1, 'stray output does not restart the encoder');
      assert.equal(child.writes.length, 2);
      assert.equal(child.killed, false);
    } finally {
      clearTimeout(timer);
      child.off('write', respondToFollowUp);
    }
  } finally {
    embeddings.close();
    fake.restore();
  }
});

test('embedding service rejects a request that becomes busy while its body is read', async () => {
  let bodyController;
  const body = new ReadableStream({
    start(controller) {
      bodyController = controller;
    },
  });
  const delayedRequest = new Request('http://local/embeddings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    duplex: 'half',
  });
  const fake = installFakeSpawn(() => new FakeChild());
  const embeddings = localEmbeddings();
  try {
    const first = embeddings.service(delayedRequest);
    const second = embeddings.service(jsonRequest({ query: 'q', documents: ['d'] }));
    const child = await fake.waitForSpawn(1);
    await nextWrite(child, 1);
    child.on('write', (texts, total) => {
      if (total === 2) {
        const rows = texts.map(() => zeros());
        queueMicrotask(() => {
          if (!child.killed) child.send(rows);
        });
      }
    });
    bodyController.enqueue(new TextEncoder().encode(JSON.stringify({
      query: 'qa',
      documents: [],
    })));
    bodyController.close();
    const firstResponse = await first;
    assert.equal(firstResponse.status, 503);
    assert.equal(await firstResponse.text(), '');
    child.send([zeros(), zeros()]);
    const secondResponse = await second;
    assert.equal(secondResponse.status, 200);
    assert.deepEqual(await secondResponse.json(), [0]);
  } finally {
    embeddings.close();
    fake.restore();
  }
});
