import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browser } from './company-helpers.mjs';
import { chromeAvailable } from './chrome.mjs';

export const skipChrome = chromeAvailable ? false : 'Chrome not found';

export async function reviewBrowser(t, run, options = {}) {
  const errors = [];
  const allowError = options.allowError ?? (() => false);
  await browser(t, async (context) => {
    const { cdp } = context;
    const remember = (kind, detail, url) => {
      const text = `${kind}: ${detail}`;
      // The URL is for the reader only: its port or IDs must not match a rule.
      if (!allowError(text)) errors.push(url ? `${text} ${url}` : text);
    };
    cdp.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      remember('uncaught error', exceptionDetails.exception?.description ?? exceptionDetails.text ?? 'unknown');
    });
    cdp.on('Runtime.consoleAPICalled', ({ type, args }) => {
      if (type !== 'error') return;
      const text = args.map((arg) => arg.value ?? arg.description ?? arg.unserializableValue ?? '').join(' ');
      remember('console error', text);
    });
    cdp.on('Log.entryAdded', ({ entry }) => {
      if (entry.level !== 'error') return;
      remember(`console log (${entry.source})`, entry.text, entry.url);
    });
    const pending = new Map();
    let lastTraffic = Date.now();
    const finished = ({ requestId }) => { pending.delete(requestId); lastTraffic = Date.now(); };
    cdp.on('Network.requestWillBeSent', ({ requestId, request, loaderId }) => {
      pending.set(requestId, { url: request.url, loaderId });
      lastTraffic = Date.now();
    });
    cdp.on('Network.loadingFinished', finished);
    cdp.on('Network.loadingFailed', finished);
    // Chrome may never report the end of a request that a reload cut off.
    cdp.on('Page.frameNavigated', ({ frame }) => {
      if (frame.parentId) return;
      for (const [id, { loaderId }] of pending) if (loaderId !== frame.loaderId) pending.delete(id);
    });
    await cdp.send('Network.enable');
    const helpers = {
      ...context,
      origin: options.origin,
      async viewport(width, height = width <= 390 ? 844 : 900) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width, height, deviceScaleFactor: 1, mobile: false,
        });
        await this.settle();
      },
      async settle() {
        await this.evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
      },
      // Signing in as someone else ends the current session, so requests still on
      // their way would be refused with 401. Let them finish first.
      async quiet() {
        const end = Date.now() + 30_000;
        while (pending.size > 0 || Date.now() - lastTraffic < 200) {
          if (Date.now() > end) assert.fail(`requests did not finish:\n${[...pending.values()].map(({ url }) => url).join('\n')}`);
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      },
      async click(selector) {
        await this.until(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return false;
          const rect = el.getClientRects();
          return rect.length > 0 && !el.disabled && !el.closest('[hidden]');
        })()`);
        await this.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
      },
      async navClick(selector) {
        await this.until(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          return !!el && el.getClientRects().length > 0 && !el.disabled && !el.closest('[hidden]');
        })()`);
        await this.rerender(() => this.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`));
      },
      async fill(selector, value) {
        await this.until(`!!document.querySelector(${JSON.stringify(selector)})`);
        await this.evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (el.type === 'checkbox' || el.type === 'radio') {
            el.checked = ${JSON.stringify(Boolean(value))};
          } else {
            el.value = ${JSON.stringify(value)};
          }
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
      },
      async fillForm(formSelector, values) {
        for (const [name, value] of Object.entries(values)) {
          const selector = `${formSelector} [name="${name}"]`;
          const exists = await this.evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);
          if (!exists) throw new Error(`missing form field ${name} in ${formSelector}`);
          const isCheckbox = await this.evaluate(`document.querySelector(${JSON.stringify(selector)}).type === 'checkbox'`);
          if (isCheckbox) await this.fill(selector, Boolean(value));
          else await this.fill(selector, value);
        }
      },
      async submit(formSelector, { nav = true } = {}) {
        const expression = `document.querySelector(${JSON.stringify(formSelector)}).requestSubmit()`;
        if (nav) {
          await this.until(`!!document.querySelector(${JSON.stringify(formSelector)})`);
          await this.rerender(() => this.evaluate(expression));
        } else {
          await this.evaluate(expression);
        }
      },
      async reload(hash) {
        await this.load(options.origin + '/' + hash);
        await this.until(`location.hash === ${JSON.stringify(hash)} && !document.querySelector('#main')?.hasAttribute('aria-busy')`);
      },
      async switchRole(persona, name) {
        await this.until(`!!document.querySelector('#account') && !document.querySelector('#account').hidden`);
        await this.evaluate("document.querySelector('#account').click()");
        const selector = `dialog[open] .account-menu [data-action="login"][data-id="${persona}"]`;
        await this.until(`!!document.querySelector(${JSON.stringify(selector)})`);
        await this.quiet();
        await this.rerender(() => this.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`));
        await this.until(`!document.querySelector('#dialog[open]') && !!document.querySelector('#nav a')
          && !document.querySelector('#main')?.hasAttribute('aria-busy')
          && document.querySelector('#account')?.innerText.includes(${JSON.stringify(name)})`);
        await this.settle();
      },
      clearErrors() {
        errors.splice(0);
      },
      assertNoErrors() {
        assert.deepEqual(errors, [], `browser errors:\n${errors.join('\n')}`);
      },
    };
    await run(helpers);
    helpers.assertNoErrors();
  });
}

export function shotRecorder(flow) {
  if (!process.env.SURF_REVIEW_SHOTS) return async () => {};
  let sequence = 0;
  return async (ui, role, screen, { focus } = {}) => {
    const directory = process.env.SURF_REVIEW_SHOTS;
    await mkdir(directory, { recursive: true });
    const number = String(++sequence).padStart(2, '0');
    const capture = async (width, height, suffix) => {
      await ui.viewport(width, height);
      await ui.evaluate('window.scrollTo(0, 0); document.querySelector("#main")?.scrollTo?.(0, 0); true');
      if (focus) await ui.evaluate(`document.querySelector(${JSON.stringify(focus)}).scrollIntoView({ block: 'center' }); true`);
      await ui.settle();
      // Drawers and the sidebar slide in; a photo taken half way hides content.
      await ui.evaluate(`Promise.all(document.getAnimations()
        .filter((entry) => Number.isFinite(entry.effect?.getComputedTiming().endTime))
        .map((entry) => entry.finished.catch(() => {}))).then(() => true)`);
      const { data } = await ui.cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      await writeFile(join(directory, `${flow}-${number}-${role}-${screen}${suffix}.png`), Buffer.from(data, 'base64'));
    };
    await capture(1280, 900, '1280');
    if (role === 'requester') await capture(390, 844, '390');
    await ui.viewport(1280, 900);
  };
}

export async function signInAs(ui, s, persona, landing = /^#home/) {
  await ui.load(s.origin + '/');
  await ui.signIn(persona);
  await ui.until(`location.hash.startsWith('#home') || location.hash.startsWith('#requests')`);
  await ui.until("!document.querySelector('#main')?.hasAttribute('aria-busy') && !!document.querySelector('#nav a')");
  await ui.settle();
  ui.clearErrors();
}

export async function setFile(ui, selector, name, content, type = 'text/markdown') {
  await ui.until(`!!document.querySelector(${JSON.stringify(selector)})`);
  await ui.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    const transfer = new DataTransfer();
    transfer.items.add(new File([${JSON.stringify(content)}], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

export async function waitToast(ui, text) {
  await ui.until(`document.querySelector('#toast')?.textContent.includes(${JSON.stringify(text)})`);
}
