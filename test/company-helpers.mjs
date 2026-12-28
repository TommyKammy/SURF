import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { start } from '../local/runtime.mjs';
import { describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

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
    const hasBody = body !== undefined && body !== null;
    if (hasBody) {
      headers['content-type'] = 'application/json';
      headers['idempotency-key'] = key;
    }
    return fetch(origin + '/api/v1/' + path, { method, headers, body: hasBody ? JSON.stringify(body) : undefined });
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

const NAVIGATION_ERROR = /Inspected target navigated or closed|Execution context was destroyed|Cannot find context with specified id/;
function untilTimeout(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  const fromEnv = Number(process.env.SURF_UNTIL_TIMEOUT_MS);
  return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : 20000;
}
let loadSeq = 0;

export function navigation({ evaluate, until }) {
  // The URL changes before the screen does, so wait for a render that started
  // after the action.
  async function rerender(action) {
    const before = await evaluate(`({
      starts: window.__surfTrace?.renderStarts ?? 0,
      ends: window.__surfTrace?.renderEnds ?? 0,
    })`);
    await action();
    await until(`(window.__surfTrace?.renderStarts ?? 0) > ${before.starts}
      && (window.__surfTrace?.renderEnds ?? 0) > ${before.ends}
      && !document.querySelector('#main')?.hasAttribute('aria-busy')`);
  }
  async function go(hash) {
    if (typeof hash !== 'string' || !hash.startsWith('#')) {
      throw new Error(`go() expects a hash starting with #: ${String(hash)}`);
    }
    if (await evaluate('location.hash') === hash) {
      throw new Error(`go(${hash}): already at ${hash}; hashchange will not fire`);
    }
    await rerender(() => evaluate(`location.hash = ${JSON.stringify(hash)}`));
    await until(`location.hash === ${JSON.stringify(hash)}`);
  }
  return { rerender, go };
}

export async function browser(t, run) {
  const profile = await temporary(t);
  const {cdp,chrome} = await launchChrome(profile);
  let originalFailure = null;
  try {
    const evaluate = async expression => {
      const result = await cdp.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
      return result.result.value;
    };
    async function until(condition, timeout) {
      const end = Date.now()+untilTimeout(timeout);
      while (Date.now()<end) {
        try {
          if (await evaluate(condition)) return;
        } catch (error) {
          if (!NAVIGATION_ERROR.test(error?.message ?? '')) throw error;
        }
        await sleep(50);
      }
      let legacy = '';
      try {
        legacy = await evaluate('location.hash + document.body.innerText.slice(0,300)');
      } catch (error) {
        legacy = 'unavailable: ' + (error?.message ?? String(error));
      }
      assert.fail(condition+' / '+legacy+'\n'+await describePage(evaluate));
    }
    const { rerender, go } = navigation({ evaluate, until });
    async function load(url) {
      const current = await evaluate('location.href');
      const target = new URL(url, current);
      const token = `__surf_load=${Date.now()}-${++loadSeq}`;
      const temp = new URL(target.href);
      temp.search = temp.search ? temp.search + '&' + token : '?' + token;
      const restore = target.origin === temp.origin
        ? target.pathname + target.search + target.hash
        : target.href;
      await cdp.send('Page.navigate', { url: temp.href });
      await until(`(() => {
        if (location.href !== ${JSON.stringify(temp.href)}) return false;
        const main = document.querySelector('#main');
        const trace = window.__surfTrace;
        return Boolean(main) && !main.hasAttribute('aria-busy')
          && (trace?.renderEnds ?? 0) >= 1
          && !main.querySelector(':scope > .loading');
      })()`);
      await evaluate(`history.replaceState(null, '', ${JSON.stringify(restore)})`);
    }
    // Screens move focus in the frame after they appear; act only after it.
    async function painted(condition) {
      await until(condition);
      await evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    }
    async function signIn(persona) {
      const selector = `[data-action=login][data-id=${JSON.stringify(persona)}]`;
      const node = `document.querySelector(${JSON.stringify(selector)})`;
      await until(`(() => {
        const el = ${node};
        return !!el && !el.disabled && el.getClientRects().length > 0;
      })()`);
      await evaluate(`${node}.click()`);
      await until(`!!document.querySelector('#nav a') && !document.querySelector('#main').hasAttribute('aria-busy')`);
    }
    async function checkRows(ids) {
      for (const id of ids) {
        const end = Date.now() + untilTimeout();
        let selected = false;
        while (Date.now() < end) {
          let result;
          try {
            result = await evaluate(`(() => {
              const id = ${JSON.stringify(String(id))};
              const find = () => [...document.querySelectorAll('[data-bulk-check]')]
                .find((box) => box.dataset.bulkCheck === id);
              const box = find();
              if (!box || box.disabled) return { ready: false };
              if (!box.checked) box.click();
              return { ready: true, checked: find()?.checked === true };
            })()`);
          } catch (error) {
            if (!NAVIGATION_ERROR.test(error?.message ?? '')) throw error;
          }
          if (result?.ready) {
            assert.ok(result.checked, `row ${id} was not selected\n${await describePage(evaluate)}`);
            selected = true;
            break;
          }
          await sleep(50);
        }
        if (!selected) {
          assert.fail(`row ${id} was not selectable\n${await describePage(evaluate)}`);
        }
      }
    }
    await run({cdp,evaluate,until,go,load,signIn,checkRows,painted,rerender});
  } catch (error) {
    originalFailure = error;
  } finally {
    const cleanupFailures = [];
    try {
      cdp.close();
    } catch (error) {
      cleanupFailures.push(error);
    }
    try {
      await stopChrome(chrome);
    } catch (error) {
      cleanupFailures.push(error);
    }
    const failures = [originalFailure, ...cleanupFailures]
      .filter((error, index, list) => error && list.indexOf(error) === index)
      .filter((error, index, list) => index === 0 || error.message !== list[0].message);
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      const combined = new Error(failures.map((error) => error.message ?? String(error)).join('\n'));
      combined.cause = failures[0];
      throw combined;
    }
  }
}
