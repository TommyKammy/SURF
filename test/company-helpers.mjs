import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { start } from '../local/runtime.mjs';
import { launchChrome, sleep, stopChrome } from './chrome.mjs';

export async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(),'surf-company-'));
  t.after(() => rm(dir,{ recursive:true, force:true, maxRetries:5, retryDelay:100 }));
  return dir;
}
export async function site(t, id, config = {}, persist = false) {
  const app = await start({ persist, company:{ id, mode:'demo', ...config } });
  const origin = app.url.origin;
  let closed = false;
  async function close() {
    if (!closed) await app.mf.dispose();
    closed = true;
  }
  t.after(close);
  function call(path, cookie, body, method = body ? 'POST' : 'GET', key = crypto.randomUUID()) {
    const headers = { origin };
    if (cookie) headers.cookie = cookie;
    if (body) {
      headers['content-type'] = 'application/json';
      headers['idempotency-key'] = key;
    }
    return fetch(origin + '/api/v1/' + path, { method, headers, body: JSON.stringify(body) });
  }
  async function login(persona) {
    const response = await call('local/login', null, { persona });
    assert.equal(response.status,200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  return { ...app, origin, call, login, close, id };
}
export async function ok(response) {
  const data = await response.json();
  assert.ok(response.ok,JSON.stringify(data));
  return data;
}

export async function browser(t, run) {
  const profile = await temporary(t);
  const {cdp,chrome} = await launchChrome(profile);
  try {
    const evaluate = async expression => {
      const result = await cdp.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
      return result.result.value;
    };
    async function until(condition) {
      const end = Date.now()+20000;
      while (Date.now()<end) {
        if (await evaluate(condition)) return;
        await sleep(50);
      }
      assert.fail(condition+' / '+await evaluate('location.hash + document.body.innerText.slice(0,300)'));
    }
    await run({cdp,evaluate,until});
  } finally {
    cdp.close();
    await stopChrome(chrome);
  }
}
