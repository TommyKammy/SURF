import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { browser, ok, site } from './company-helpers.mjs';
import { CHROME_BIN, chromeAvailable, sleep } from './chrome.mjs';

const priorities = [[4, 4, 3, 2], [4, 3, 2, 2], [3, 2, 2, 1], [2, 2, 1, 1]];

test('browser harness helpers handle delayed screens, aborted work, traces and leaked stderr', {
  skip: !chromeAvailable,
  timeout: 180_000,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true, priorities });
  const requester = await s.login('requester');
  const agent = await s.login('agent');
  const makeTicket = async (title) => (await ok(await s.call('tickets', requester, {
    title, description: 'Browser harness ticket', topic: 'network', impact: 2, urgency: 2, intakeVersion: '1',
  }))).ticket.id;
  const waitRequester = async (id) => {
    const row = (await ok(await s.call('tickets/' + id, agent))).ticket;
    await ok(await s.call('tickets/' + id, agent, {
      version: row.version, status: 'waiting_user', category: row.category,
      impact: row.impact, urgency: row.urgency, assigneeId: row.assignee_id,
      groupId: row.group_id, tags: row.tags,
    }, 'PATCH'));
  };
  const listIds = [await makeTicket('Harness list 1'), await makeTicket('Harness list 2'), await makeTicket('Harness list 3')];
  const replyBuggy = await makeTicket('Harness retry buggy');
  const replyFixed = await makeTicket('Harness retry fixed');
  await waitRequester(replyBuggy);
  await waitRequester(replyFixed);

  await t.test('checkRows selects delayed cached list rows after direct clicks are ignored', async (t) => {
    await browser(t, async ({ evaluate, until, go, load, signIn, checkRows }) => {
      await load(s.origin);
      await signIn('agent');
      await go('#tickets?queue=group&due=any&groupId=helpdesk');
      await until(`!!document.querySelector('[data-bulk-check="${listIds[0]}"]')`);
      await go('#home');
      await evaluate(`(() => {
        const real = window.fetch;
        const gate = new Promise((resolve) => { window.__openLists = resolve; });
        window.fetch = async (input, init) => {
          const raw = typeof input === 'string' ? input : input.url;
          const url = new URL(raw, location.href);
          const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
          if (method === 'GET' && url.pathname === '/api/v1/tickets') {
            const response = await real(input, init);
            await gate;
            return response;
          }
          return real(input, init);
        };
      })()`);
      await go('#tickets?queue=group&due=any&groupId=helpdesk');
      assert.equal(await evaluate(`document.querySelector('[data-bulk-check="${listIds[0]}"]')?.disabled`), true);
      const direct = await evaluate(`(() => {
        const ids = ${JSON.stringify(listIds)};
        const boxes = ids.map((id) => [...document.querySelectorAll('[data-bulk-check]')]
          .find((box) => box.dataset.bulkCheck === id));
        const disabled = boxes.map((box) => Boolean(box?.disabled));
        for (const box of boxes) box?.click();
        return {
          disabled,
          checked: document.querySelectorAll('[data-bulk-check]:checked').length,
          selected: document.querySelector('main [data-bulk-count]')?.innerText ?? '',
        };
      })()`);
      assert.ok(direct.disabled.every(Boolean));
      assert.equal(direct.checked, 0);
      assert.doesNotMatch(direct.selected, /[1-9]\s*件選択中/);
      const selecting = checkRows(listIds);
      await sleep(100);
      assert.equal(await evaluate("document.querySelectorAll('[data-bulk-check]:checked').length"), 0);
      await evaluate('window.__openLists()');
      await selecting;
      const selected = await evaluate(`({
        checked: [...document.querySelectorAll('[data-bulk-check]:checked')].map((box) => box.dataset.bulkCheck).sort(),
        label: document.querySelector('[data-bulk-count]')?.innerText ?? '',
      })`);
      assert.deepEqual(selected.checked, [...listIds].sort());
      assert.match(selected.label, /3 件選択中/);
    });
  });

  await t.test('go waits for a delayed hashchange render while a raw move leaves the old screen', async (t) => {
    await browser(t, async ({ cdp, evaluate, until, go, load, signIn }) => {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
          const add = window.addEventListener;
          window.addEventListener = function (type, listener, options) {
            if (type === 'hashchange' && typeof listener === 'function') {
              const wrapped = async function (event) {
                await window.__moveGate;
                listener.call(this, event);
              };
              return add.call(this, type, wrapped, options);
            }
            return add.apply(this, arguments);
          };
        })();`,
      });
      await load(s.origin);
      await signIn('agent');
      await until(`!!document.querySelector('.today-band')`);
      const hold = "window.__moveGate = new Promise((resolve) => { window.__openMove = resolve; }); true";
      // These reads look at the old screen on purpose, so they bypass the stale screen check.
      const peek = async (expression) => (await cdp.raw('Runtime.evaluate', { expression, returnByValue: true })).result.value;
      await evaluate(hold);
      await evaluate("location.hash='#tickets'");
      assert.equal(await peek(`location.hash === '#tickets' && !!document.querySelector('#nav a')
        && !!document.querySelector('.today-band') && !document.querySelector('[data-ticket-list]')`), true);
      await peek('window.__openMove()');
      await until(`!!document.querySelector('[data-ticket-list]') && !document.querySelector('#main').hasAttribute('aria-busy')`);
      await evaluate(hold);
      let arrived = false;
      const moving = go('#home').then(() => { arrived = true; });
      while (await peek('location.hash') !== '#home') await sleep(10);
      await sleep(150);
      assert.equal(arrived, false);
      await peek('window.__openMove()');
      await moving;
      assert.equal(await evaluate(`location.hash === '#home' && !!document.querySelector('.today-band')
        && !document.querySelector('[data-ticket-list]')`), true);
    });
  });

  await t.test('signIn waits for the home render after a delayed me response', async (t) => {
    const delayMe = `(() => {
      const real = window.fetch;
      const gate = new Promise((resolve) => { window.__openMe = resolve; });
      window.fetch = async (input, init) => {
        const raw = typeof input === 'string' ? input : input.url;
        const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
        if (method === 'GET' && String(raw).endsWith('/api/v1/me')) {
          const response = await real(input, init);
          await gate;
          return response;
        }
        return real(input, init);
      };
    })()`;
    await browser(t, async ({ evaluate, until, load }) => {
      await load(s.origin);
      await evaluate(delayMe);
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      assert.equal(await evaluate(`location.hash === '#home' && !document.querySelector('#nav a')`), true);
      await evaluate('window.__openMe()');
      await until(`!!document.querySelector('#nav a') && !document.querySelector('#main').hasAttribute('aria-busy')`);
    });
    await browser(t, async ({ evaluate, until, load, signIn }) => {
      await load(s.origin);
      await evaluate(delayMe);
      let signedIn = false;
      const signing = signIn('admin').then(() => { signedIn = true; });
      await until("location.hash==='#home'");
      await sleep(150);
      assert.equal(signedIn, false);
      await evaluate('window.__openMe()');
      await signing;
      assert.equal(await evaluate(`location.hash === '#home' && !!document.querySelector('#nav a')
        && !document.querySelector('#main').hasAttribute('aria-busy') && !document.querySelector('#account').hidden`), true);
    });
  });

  await t.test('painted waits until the opened editor has taken the focus', async (t) => {
    await browser(t, async ({ evaluate, until, go, load, signIn, painted }) => {
      const focused = "document.activeElement === document.querySelector('#item-detail .detail-body > h2')";
      await load(s.origin);
      await signIn('admin');
      await go('#workflows');
      await until("!!document.querySelector('[data-designer=new]')");
      await evaluate(`(() => {
        const frame = window.requestAnimationFrame.bind(window);
        const gate = new Promise((resolve) => { window.__openFrames = resolve; });
        window.requestAnimationFrame = (callback) => { void gate.then(() => frame(callback)); return 0; };
        document.querySelector('[data-designer=new]').click();
      })()`);
      await until("!!document.querySelector('.designer-editor')");
      assert.equal(await evaluate(focused), false);
      let ready = false;
      const waiting = painted("!!document.querySelector('.designer-editor')").then(() => { ready = true; });
      await sleep(150);
      assert.equal(ready, false);
      await evaluate('window.__openFrames()');
      await waiting;
      assert.equal(await evaluate(focused), true);
    });
  });

  await t.test('until survives document replacement while evaluate and other errors fail', async (t) => {
    await browser(t, async ({ evaluate, until, load, signIn }) => {
      await load(s.origin);
      await signIn('agent');
      const started = Date.now();
      await assert.rejects(
        () => until(`(() => { throw new Error('boom-marker'); })()`, 5000),
        /boom-marker/,
      );
      assert.ok(Date.now() - started < 2000);
      const swapped = `${s.origin}/?swapped=1#tickets?queue=group&due=any&groupId=helpdesk`;
      await until(`(() => {
        if (location.search === '?swapped=1') {
          return document.readyState === 'complete'
            && !!document.querySelector('#nav a')
            && !document.querySelector('#main').hasAttribute('aria-busy');
        }
        if (!window.__swapTriggered) {
          window.__swapTriggered = true;
          setTimeout(() => { location.href = ${JSON.stringify(swapped)}; }, 0);
          return new Promise(() => {});
        }
        return false;
      })()`, 8000);
      const next = `${s.origin}/?swapped=2#home`;
      await assert.rejects(
        () => evaluate(`(() => {
          setTimeout(() => { location.href = ${JSON.stringify(next)}; }, 0);
          return new Promise(() => {});
        })()`),
        /Inspected target navigated or closed|Execution context was destroyed|Cannot find context with specified id/,
      );
      await until(`location.search === '?swapped=2' && document.readyState === 'complete'
        && !document.querySelector('#main').hasAttribute('aria-busy')`, 5000);
    });
  });

  await t.test('timeout descriptions include trace records without input or query values', async (t) => {
    const inputMarker = 'SECRET_INPUT_VALUE_MARKER_71';
    const queryMarker = 'SECRET_QUERY_VALUE_MARKER_93';
    await browser(t, async ({ evaluate, until, load, signIn }) => {
      await load(s.origin);
      await signIn('agent');
      const status = await evaluate(`(async () => {
        const response = await fetch('/api/v1/tickets?secretQuery=${queryMarker}');
        const input = document.createElement('input');
        input.id = 'trace-input';
        input.name = 'trace-note';
        input.value = ${JSON.stringify(inputMarker)};
        document.body.append(input);
        input.focus();
        const button = document.createElement('button');
        button.type = 'button';
        button.id = 'trace-disabled';
        button.dataset.action = 'trace-disabled';
        button.disabled = true;
        document.body.append(button);
        button.click();
        return response.status;
      })()`);
      assert.equal(status, 200);
      let failure = null;
      try {
        await until('false', 500);
      } catch (error) {
        failure = error;
      }
      assert.ok(failure, 'until should time out');
      const message = failure.message;
      assert.match(message, /render-start/);
      assert.match(message, /render-end/);
      assert.match(message, /net-start/);
      assert.match(message, /net-response/);
      assert.match(message, /click-ignored/);
      assert.match(message, /disabled=true/);
      assert.match(message, /keys=secretQuery/);
      assert.equal(message.includes(inputMarker), false);
      assert.equal(message.includes(queryMarker), false);
      const previous = process.env.SURF_UNTIL_TIMEOUT_MS;
      process.env.SURF_UNTIL_TIMEOUT_MS = '200';
      try {
        const envStarted = Date.now();
        await assert.rejects(() => until('false'), /false/);
        assert.ok(Date.now() - envStarted < 3000);
      } finally {
        if (previous === undefined) delete process.env.SURF_UNTIL_TIMEOUT_MS;
        else process.env.SURF_UNTIL_TIMEOUT_MS = previous;
      }
    });
  });

  await t.test('reply retry ignores the second submit after the dynamic import settles', async (t) => {
    const openAnswer = async ({ evaluate, until, id }) => {
      const selector = `[data-action=portal-answer][data-id="${id}"]`;
      await until(`!!document.querySelector(${JSON.stringify(selector)})`);
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
      await until("!!document.querySelector('#portal-answer textarea')");
    };
    const install = async ({ evaluate, until }) => {
      await evaluate(`{
        const send = window.fetch.bind(window);
        window.keys = [];
        window.fetch = async (url, opts) => {
          if (!String(url).endsWith('/replies') || opts?.method !== 'POST') return send(url, opts);
          const first = window.keys.push(opts.headers['idempotency-key']) === 1;
          const response = await send(url, opts);
          if (first && response.ok) {
            await new Promise((resolve) => { window.release = resolve; });
            throw new TypeError('Synthetic lost response');
          }
          return response;
        };
        window.answerForm = document.querySelector('#portal-answer');
        answerForm.elements.body.value = 'First';
        answerForm.requestSubmit();
      }`);
      await until("!!window.release && answerForm.getAttribute('aria-busy') === 'true'");
    };
    await browser(t, async ({ evaluate, until, load, signIn }) => {
      await load(s.origin);
      await signIn('requester');
      await openAnswer({ evaluate, until, id: replyBuggy });
      await install({ evaluate, until });
      await evaluate('answerForm.requestSubmit(); window.release();');
      await until('window.keys.length === 2');
      assert.equal(await evaluate('window.keys.length'), 2);
    });
    await browser(t, async ({ evaluate, until, load, signIn }) => {
      await load(s.origin);
      await signIn('requester');
      await openAnswer({ evaluate, until, id: replyFixed });
      await install({ evaluate, until });
      await evaluate(`(async () => {
        answerForm.requestSubmit();
        await import('/views/portal-search.js');
        await new Promise((resolve) => setTimeout(resolve, 0));
      })()`);
      assert.equal(await evaluate('window.keys.length'), 1);
      await evaluate('window.release()');
      await until("!answerForm.querySelector('.form-error').hidden && !answerForm.querySelector('button.primary').disabled");
      assert.equal(await evaluate('window.keys.length'), 1);
    });
  });

  await t.test('release helper after an aborted response does not fail the caller', async (t) => {
    await browser(t, async ({ evaluate, load }) => {
      await load(s.origin);
      const result = await evaluate(`(async () => {
        const originalFetch = window.fetch.bind(window);
        window.__meCallsB = 0;
        window.__releaseMeB = null;
        window.fetch = (input, init) => {
          const url = typeof input === 'string' ? input : input.url;
          if (url.endsWith('/api/v1/me') && window.__meCallsB++ === 0) {
            const response = originalFetch(input, init);
            return new Promise((resolve, reject) => {
              let settled = false;
              const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
              const finish = (fn) => (value) => {
                if (settled) return;
                settled = true;
                signal?.removeEventListener?.('abort', onAbort);
                fn(value);
              };
              const ok = finish(resolve), fail = finish(reject);
              const onAbort = () => fail(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
              if (signal?.aborted) onAbort();
              else signal?.addEventListener?.('abort', onAbort, { once: true });
              response.then(undefined, fail);
              window.__releaseMeB = () => { response.then(ok, fail); };
            });
          }
          return originalFetch(input, init);
        };
        const controller = new AbortController();
        const request = window.fetch('/api/v1/me', { signal: controller.signal })
          .then(() => ({ ok: true }), (error) => ({ error: error.name }));
        controller.abort();
        const settled = await Promise.race([
          request,
          new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 1000)),
        ]);
        let threw = false;
        let returned = null;
        try {
          returned = window.__releaseMeB();
          await returned;
        } catch {
          threw = true;
        }
        return { settled, threw, returnsPromise: returned instanceof Promise };
      })()`);
      assert.deepEqual(result.settled, { error: 'AbortError' });
      assert.equal(result.threw, false);
      assert.equal(result.returnsPromise, false);
    });
  });

  await t.test('failing browser test exits and leaves no Chrome when a detached child holds stderr', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'surf-harness-leak-'));
    const wrapperPidFile = join(dir, 'wrapper.pid');
    const sleeperPidFile = join(dir, 'sleeper.pid');
    const launcher = join(dir, 'sleeper.mjs');
    const wrapper = join(dir, 'chrome-wrapper.sh');
    const failingTest = join(dir, 'failing.test.mjs');
    const pidAlive = (pid) => {
      if (!pid) return false;
      try { process.kill(pid, 0); return true; } catch { return false; }
    };
    const stopDetached = async (pid) => {
      if (!pid) return;
      try { process.kill(-pid, 'SIGKILL'); } catch { /* group already gone */ }
      try { process.kill(pid, 'SIGKILL'); } catch { /* process already gone */ }
      const deadline = Date.now() + 1000;
      while (pidAlive(pid) && Date.now() < deadline) await sleep(25);
    };
    t.after(() => rm(dir, { recursive: true, force: true }));
    await writeFile(launcher, `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
  detached: true,
  stdio: ['ignore', 'ignore', 'inherit'],
});
writeFileSync(process.argv[2], String(child.pid));
child.unref();
`);
    await writeFile(wrapper, `#!/bin/sh
echo $$ > "$SURF_WRAPPER_PID_FILE"
"$SURF_NODE" "$SURF_SLEEPER_LAUNCHER" "$SURF_SLEEPER_PID_FILE"
exec "$SURF_REAL_CHROME" "$@"
`);
    await chmod(wrapper, 0o755);
    const helpersUrl = pathToFileURL(join(fileURLToPath(new URL('../', import.meta.url)), 'test', 'company-helpers.mjs')).href;
    await writeFile(failingTest, `import { test } from 'node:test';
import { browser } from ${JSON.stringify(helpersUrl)};
test('intentional browser failure', async (t) => {
  await browser(t, async ({ evaluate }) => {
    await evaluate('document.readyState');
    throw new Error('intentional failure');
  });
});
`);
    let wrapperPid = 0;
    let sleeperPid = 0;
    let exit = null;
    try {
      const started = Date.now();
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const child = spawn(process.execPath, ['--test', failingTest], {
        cwd: dir,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...env,
          SURF_ENVIRONMENT: 'development',
          SURF_CHROME_BIN: wrapper,
          SURF_REAL_CHROME: CHROME_BIN,
          SURF_NODE: process.execPath,
          SURF_SLEEPER_LAUNCHER: launcher,
          SURF_SLEEPER_PID_FILE: sleeperPidFile,
          SURF_WRAPPER_PID_FILE: wrapperPidFile,
        },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      exit = await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already gone */ }
          try { child.kill('SIGKILL'); } catch { /* already gone */ }
          resolve({ timedOut: true, code: null, signal: null, elapsed: Date.now() - started, stdout, stderr });
        }, 30_000);
        child.once('exit', (code, signal) => {
          clearTimeout(timer);
          resolve({ timedOut: false, code, signal, elapsed: Date.now() - started, stdout, stderr });
        });
      });
      try { wrapperPid = Number((await readFile(wrapperPidFile, 'utf8')).trim()) || 0; } catch { /* startup failed */ }
      try { sleeperPid = Number((await readFile(sleeperPidFile, 'utf8')).trim()) || 0; } catch { /* startup failed */ }
      assert.equal(exit.timedOut, false, `failing test timed out: ${exit.stderr}`);
      assert.equal(exit.code, 1, exit.stdout + exit.stderr);
      assert.ok(wrapperPid > 0, 'wrapper did not record the Chrome pid');
      assert.equal(pidAlive(wrapperPid), false, `Chrome pid ${wrapperPid} is still running`);
    } finally {
      await stopDetached(sleeperPid);
      if (wrapperPid && pidAlive(wrapperPid)) {
        try { process.kill(-wrapperPid, 'SIGKILL'); } catch { /* group already gone */ }
        try { process.kill(wrapperPid, 'SIGKILL'); } catch { /* process already gone */ }
      }
    }
  });
});

test('stale screen detection catches delayed navigation reads and actions', {
  skip: !chromeAvailable,
  timeout: 300_000,
}, async (t) => {
  const caseDir = await mkdtemp(join(tmpdir(), 'surf-stale-harness-'));
  await mkdir(join(caseDir, 'test'), { recursive: true });
  t.after(() => rm(caseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const helpersUrl = pathToFileURL(join(fileURLToPath(new URL('../', import.meta.url)), 'test', 'company-helpers.mjs')).href;
  const page = `<!doctype html>
<html><body>
<nav><a id="to-home" href="#home">home</a> <a id="to-tickets" href="#tickets">tickets</a></nav>
<button id="dirty" type="button">dirty</button>
<main id="main" tabindex="-1"></main>
<dialog id="dialog"></dialog>
<script>
  const main = document.querySelector('#main');
  const dialog = document.querySelector('#dialog');
  window.dirty = false;
  window.__stable = location.hash || '#home';
  document.querySelector('#dirty').addEventListener('click', () => { window.dirty = true; });
  const label = (hash) => String(hash || '#home').replace(/^#/, '').split('?')[0];
  async function render() {
    main.setAttribute('aria-busy', 'true');
    await new Promise((resolve) => setTimeout(resolve, 20));
    main.innerHTML = '<h1>' + label(location.hash) + '</h1>';
    main.removeAttribute('aria-busy');
    window.__stable = location.hash || '#home';
  }
  window.addEventListener('hashchange', async () => {
    if (window.dirty) {
      const choice = await new Promise((resolve) => {
        const finish = (value) => { dialog.close(); resolve(value); };
        dialog.innerHTML = '<p>unsaved changes</p><button id="continue" type="button">keep</button><button id="discard" type="button">discard</button>';
        dialog.querySelector('#continue').onclick = () => finish('keep');
        dialog.querySelector('#discard').onclick = () => finish('discard');
        dialog.showModal();
      });
      if (choice === 'keep') {
        history.replaceState(null, '', window.__stable);
        return;
      }
      window.dirty = false;
    }
    await render();
  });
  render();
</script>
</body></html>`;
  const header = `import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { browser } from ${JSON.stringify(helpersUrl)};

const PAGE = ${JSON.stringify(page)};
function startServer() {
  return new Promise((resolve) => {
    const server = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(PAGE);
    });
    server.listen(0, '127.0.0.1', () => resolve({
      server,
      origin: 'http://127.0.0.1:' + server.address().port,
    }));
  });
}
`;
  const source = (cases) => header + cases.map((item) => `
test(${JSON.stringify(item.name)}, { timeout: 120_000 }, async (t) => {
  const { server, origin } = await startServer();
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections?.();
  }));
  await browser(t, async ({ evaluate, until, go, rerender, load }) => {
${item.body}
  });
});
`).join('\n');
  const run = async (name, text, extraEnv = {}) => {
    const file = join(caseDir, 'test', name);
    await writeFile(file, text);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    delete env.SURF_HASH_DELAY_MS;
    delete env.SURF_STALE_LOG;
    env.SURF_ENVIRONMENT = 'development';
    env.SURF_CHROME_BIN = CHROME_BIN;
    Object.assign(env, extraEnv);
    const child = spawn(process.execPath, ['--test', '--test-force-exit', file], {
      cwd: caseDir,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const exit = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already gone */ }
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
        resolve({ timedOut: true, code: null, signal: null });
      }, 120_000);
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        resolve({ timedOut: false, code, signal });
      });
    });
    return { ...exit, output: stdout + stderr };
  };

  await t.test('go, rerender, repeated waits and unsaved confirmation pass', async () => {
    const result = await run('pass-case.test.mjs', source([{
      name: 'navigation helpers and waits',
      body: `    await load(origin);
    assert.equal(await evaluate("document.querySelector('#main h1').textContent"), 'home');
    await go('#tickets');
    assert.equal(await evaluate("document.querySelector('#main h1').textContent"), 'tickets');
    await rerender(() => evaluate("document.querySelector('#to-home').click()"));
    assert.equal(await evaluate("document.querySelector('#main h1').textContent"), 'home');
    await evaluate("location.hash = '#tickets'");
    await until("document.querySelector('#main h1').textContent === 'tickets'");
    await evaluate("document.querySelector('#dirty').click()");
    assert.equal(await evaluate("window.dirty"), true);
    await evaluate("location.hash = '#home'");
    await until("!!document.querySelector('#dialog[open]')");
    assert.match(await evaluate("document.querySelector('#dialog').textContent"), /unsaved changes/);
    await evaluate("document.querySelector('#continue').click()");
    await until("!document.querySelector('#dialog[open]') && location.hash === '#tickets'");
    assert.equal(await evaluate("document.querySelector('#main h1').textContent"), 'tickets');
    await evaluate("document.querySelector('#dirty').click()");
    await evaluate("location.hash = '#home'");
    await until("!!document.querySelector('#dialog[open]')");
    await rerender(() => evaluate("document.querySelector('#discard').click()"));
    assert.equal(await evaluate("document.querySelector('#main h1').textContent"), 'home');`,
    }]), { SURF_HASH_DELAY_MS: '300' });
    assert.equal(result.timedOut, false, result.output);
    assert.equal(result.code, 0, result.output);
  });

  await t.test('stale reads, actions and one-off falsy reads fail', async () => {
    const result = await run('fail-cases.test.mjs', source([
      {
        name: 'stale read fails',
        body: `    await load(origin);
    await go('#tickets');
    await evaluate("location.hash = '#home'");
    await evaluate("document.querySelector('#main h1').textContent + ' READ_FAIL_MARKER'");`,
      },
      {
        name: 'stale action fails at the next send',
        body: `    await load(origin);
    await go('#tickets');
    await evaluate("location.hash = '#home'");
    await evaluate("(() => { document.querySelector('#main').dataset.touched = 'ACTION_FAIL_MARKER'; })()");
    await evaluate("document.querySelector('#main').dataset.touched");`,
      },
      {
        name: 'stale falsy read fails at the next send',
        body: `    await load(origin);
    await go('#tickets');
    await evaluate("location.hash = '#home'");
    await evaluate("document.querySelector('#main h1').textContent === 'NO_SUCH FALSY_FAIL_MARKER'");
    await evaluate("document.querySelector('#main h1').textContent");`,
      },
      {
        name: 'a one-off read is not excused by an earlier wait for the same thing',
        body: `    await load(origin);
    await evaluate("location.hash = '#tickets'");
    const probe = "document.querySelector('#main h1').textContent === 'NO_SUCH REPEAT_FAIL_MARKER'";
    await evaluate(probe);
    await evaluate(probe);
    // Wait inside the page: polling from here would hide the repeated probe.
    await evaluate("new Promise((done) => { const timer = setInterval(() => { if (document.querySelector('#main h1').textContent === 'tickets' && !document.querySelector('#main').hasAttribute('aria-busy')) { clearInterval(timer); setTimeout(done, 50); } }, 10); })");
    await evaluate("location.hash = '#home'");
    await evaluate(probe);
    await evaluate("location.hash");`,
      },
      {
        name: 'last candidate fails when closing',
        body: `    await load(origin);
    await go('#tickets');
    await evaluate("location.hash = '#home'");
    await evaluate("document.querySelector('#main h1').textContent === 'NO_SUCH LAST_FAIL_MARKER'");`,
      },
      {
        name: 'closing keeps the original failure',
        body: `    await load(origin);
    await go('#tickets');
    await evaluate("location.hash = '#home'");
    await evaluate("document.querySelector('#main h1').textContent === 'NO_SUCH BOTH_FAIL_MARKER'");
    throw new Error('ORIGINAL_FAILURE_MARKER');`,
      },
    ]), { SURF_HASH_DELAY_MS: '300' });
    assert.equal(result.timedOut, false, result.output);
    assert.equal(result.code, 1, result.output);
    for (const marker of [
      'READ_FAIL_MARKER',
      'ACTION_FAIL_MARKER',
      'FALSY_FAIL_MARKER',
      'REPEAT_FAIL_MARKER',
      'LAST_FAIL_MARKER',
      'BOTH_FAIL_MARKER',
      'ORIGINAL_FAILURE_MARKER',
      'stale screen read during navigation',
      'stale screen action during navigation',
      'stale screen falsy during navigation',
    ]) {
      assert.ok(result.output.includes(marker), `missing ${marker}\n${result.output}`);
    }
    assert.match(result.output, /test\/fail-cases\.test\.mjs:\d+/);
    assert.match(result.output, /url: http:\/\/127\.0\.0\.1:\d+\/#home/);
  });

  await t.test('without SURF_HASH_DELAY_MS the instrumentation does nothing', async () => {
    const result = await run('no-env-case.test.mjs', source([{
      name: 'no delay checks',
      body: `    await load(origin);
    assert.equal(await evaluate("window.__surfNav === undefined"), true);
    await evaluate("location.hash = '#tickets'");
    await evaluate("document.querySelector('#main h1').textContent === 'NOPE'");
    await until("location.hash === '#tickets' && document.querySelector('#main h1').textContent === 'tickets'");`,
    }]));
    assert.equal(result.timedOut, false, result.output);
    assert.equal(result.code, 0, result.output);
  });

  await t.test('SURF_STALE_LOG records findings without failing', async () => {
    const logPath = join(caseDir, 'stale.log');
    const result = await run('log-case.test.mjs', source([{
      name: 'logged stale read',
      body: `    await load(origin);
    await go('#tickets');
    await evaluate("location.hash = '#home'");
    await evaluate("document.querySelector('#main h1').textContent + ' LOG_FAIL_MARKER'");
    await until("location.hash === '#home' && document.querySelector('#main h1').textContent === 'home'");`,
    }]), { SURF_HASH_DELAY_MS: '300', SURF_STALE_LOG: logPath });
    assert.equal(result.timedOut, false, result.output);
    assert.equal(result.code, 0, result.output);
    const lines = (await readFile(logPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    const entry = lines.find((item) => item.expression?.includes('LOG_FAIL_MARKER'));
    assert.ok(entry, JSON.stringify(lines));
    assert.equal(entry.kind, 'read');
    assert.ok(entry.at.some((frame) => /test\/log-case\.test\.mjs:\d+/.test(frame)), JSON.stringify(entry));
    assert.match(entry.url, /\/#home$/);
  });
});
