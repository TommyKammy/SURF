import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, ok, site } from './company-helpers.mjs';
import { chromeAvailable } from './chrome.mjs';

const ticketId = (index) => `c5000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const createdAt = '2026-12-01T00:00:00.000Z';

async function seedTickets(s) {
  for (let start = 1; start <= 250; start += 50) {
    await s.db.batch(Array.from({ length: 50 }, (_, offset) => s.db.prepare(
      `INSERT INTO tickets(id,requester_id,title,description,category,impact,urgency,status,
        group_id,assignee_id,tags,created_at,updated_at,kind)
       VALUES (?,'requester',?,'D','other',1,1,'open','helpdesk','agent','',?,?,'incident')`,
    ).bind(ticketId(start + offset), `Load more ${start + offset}`, createdAt, createdAt)));
  }
}

async function openList({ cdp, evaluate, until, go, load, signIn }, s, hash) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280, height: 900, deviceScaleFactor: 1, mobile: false,
  });
  await load(s.origin);
  await signIn('agent');
  await go(hash);
  await until("document.querySelectorAll('#main [data-ticket-list] [data-row-id]').length === 100");
  return { evaluate, until };
}

test('load more refreshes deadlines, survives cache expiry, keeps focus and selection', {
  skip: !chromeAvailable,
  timeout: 300_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  await seedTickets(s);
  const admin = await s.login('admin');

  for (const hash of ['#tickets?due=any', '#tickets?status=open']) {
    await t.test(`a public reply changes the displayed deadline after loading more on ${hash}`, async (t) => {
      await browser(t, async (helpers) => {
        const { evaluate, until } = await openList(helpers, s, hash);
        const id = await evaluate(`(() => {
          const row = [...document.querySelectorAll('#main [data-ticket-list] [data-row-id]')]
            .find((item) => item.dataset.rowId.startsWith('c5000000-')
              && item.querySelector('.due-cell')?.innerText.includes('応答期限'));
          return row?.dataset.rowId ?? '';
        })()`);
        assert.ok(id, 'a seeded ticket is visible on the first page');
        const dueText = () => evaluate(
          `document.querySelector('#main [data-row-id="${id}"] .due-cell')?.innerText.replace(/\\s+/g, ' ') ?? ''`,
        );
        const before = await dueText();
        assert.match(before, /応答期限/);
        await ok(await s.call('tickets/' + id + '/replies', admin, {
          body: 'Public reply from the API', visibility: 'public',
        }));
        await evaluate(`(() => {
          const button = document.querySelector('#main [data-action=ticket-load-more]');
          button.focus();
          button.click();
        })()`);
        await until("document.querySelectorAll('#main [data-ticket-list] [data-row-id]').length === 200");
        // The reply met the response target, so the row now shows the later
        // resolution deadline. In deadline order it moves behind the open ones.
        const after = await dueText();
        assert.doesNotMatch(after, /応答期限/);
        if (hash.includes('status=open')) assert.match(after, /解決期限/);
      });
    });
  }

  for (const hash of ['#tickets?due=any', '#tickets?status=open']) {
    await t.test(`six minutes later load more reaches 200 rows on ${hash}`, async (t) => {
      await browser(t, async (helpers) => {
        const { evaluate, until } = await openList(helpers, s, hash);
        await evaluate(`(() => {
          const realNow = Date.now.bind(Date);
          Date.now = () => realNow() + 6 * 60_000;
        })()`);
        await evaluate(`(() => {
          const button = document.querySelector('#main [data-action=ticket-load-more]');
          button.focus();
          button.click();
        })()`);
        await until("document.querySelectorAll('#main [data-ticket-list] [data-row-id]').length === 200");
      });
    });
  }

  await t.test('focus moves to the first continuation row and bulk selection stays checked', async (t) => {
    await browser(t, async (helpers) => {
      const { evaluate, until } = await openList(helpers, s, '#tickets?due=any');
      const before = await evaluate(`[...document.querySelectorAll('#main [data-ticket-list] [data-row-id]')]
        .map((row) => row.dataset.rowId)`);
      const selectedIds = before.slice(0, 2);
      for (const id of selectedIds) {
        await evaluate(`(() => {
          const box = document.querySelector('#main [data-ticket-list] [data-bulk-check="${id}"]');
          if (!box) throw new Error('missing checkbox ${id}');
          box.click();
          return box.checked;
        })()`);
      }
      await until(`document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]:checked').length === 2
        && (document.querySelector('[data-bulk-count]')?.innerText ?? '').includes('2 件選択中')`);
      await evaluate(`(() => {
        const button = document.querySelector('#main [data-action=ticket-load-more]');
        button.focus();
        button.click();
      })()`);
      await until("document.querySelectorAll('#main [data-ticket-list] [data-row-id]').length === 200");
      const result = await evaluate(`(() => {
        const rows = [...document.querySelectorAll('#main [data-ticket-list] [data-row-id]')];
        const active = document.activeElement;
        return {
          ids: rows.map((row) => row.dataset.rowId),
          focusedRow: active?.closest?.('[data-row-id]')?.dataset?.rowId ?? '',
          focusedOpen: active?.dataset?.open ?? '',
          checked: [...document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]:checked')]
            .map((box) => box.dataset.bulkCheck).sort(),
          count: document.querySelector('[data-bulk-count]')?.innerText ?? '',
        };
      })()`);
      const expectedFirst = result.ids[before.length];
      assert.ok(expectedFirst, 'a continuation row is present');
      assert.equal(result.focusedRow, expectedFirst);
      assert.equal(result.focusedOpen, expectedFirst);
      assert.deepEqual(result.checked, [...selectedIds].sort());
      assert.match(result.count, /2 件選択中/);
    });
  });
});
