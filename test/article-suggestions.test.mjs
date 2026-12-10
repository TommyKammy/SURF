import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createArticleSuggestionController,
  deskSuggestionTerm,
  intakeSuggestionTerm,
  isComposingInput,
  suggestionDelay,
  unicodeLength,
} from '../public/article-suggestions.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function settle() {
  return new Promise((resolve) => setImmediate(resolve));
}

function fakeTimers() {
  const timers = [];
  const schedule = (callback, delay) => {
    const timer = { callback, delay, cancelled: false };
    timers.push(timer);
    return timer;
  };
  const cancel = (timer) => { timer.cancelled = true; };
  const active = () => timers.filter((timer) => !timer.cancelled);
  const runLatest = () => {
    const timer = active().at(-1);
    assert.ok(timer, 'expected an active suggestion timer');
    timer.cancelled = true;
    timer.callback();
    return timer;
  };
  return { timers, schedule, cancel, active, runLatest };
}

function harness() {
  const timers = fakeTimers();
  const loads = [];
  const renders = [];
  const clears = [];
  const controller = createArticleSuggestionController({
    load(term, signal) {
      const request = deferred();
      loads.push({ term, signal, ...request });
      return request.promise;
    },
    render(articles, term) {
      renders.push({ articles, term });
    },
    clear() {
      clears.push(true);
    },
    schedule: timers.schedule,
    cancel: timers.cancel,
  });
  return { controller, timers, loads, renders, clears };
}

test('suggestion delays use Unicode characters and the 300/200 ms boundary', () => {
  assert.equal(unicodeLength('😀あ'), 2);
  assert.equal(unicodeLength('😀あい'), 3);
  assert.equal(suggestionDelay(''), null);
  assert.equal(suggestionDelay('a'), null);
  assert.equal(suggestionDelay('あ'), null);
  assert.equal(suggestionDelay('😀'), null);
  assert.equal(suggestionDelay('ab'), 300);
  assert.equal(suggestionDelay('あい'), 300);
  assert.equal(suggestionDelay('😀あ'), 300);
  assert.equal(suggestionDelay('abc'), 200);
  assert.equal(suggestionDelay('あいう'), 200);
  assert.equal(suggestionDelay('😀あい'), 200);
  assert.equal(suggestionDelay('  ab  '), 300);
});

test('each intake keeps its existing search-term assembly and limits', () => {
  assert.equal(intakeSuggestionTerm('  VPN 障害  ', '本文'), 'VPN 障害');
  assert.equal(intakeSuggestionTerm('   ', '  本文だけ  '), '本文だけ');
  assert.equal(intakeSuggestionTerm('', ''), '');
  assert.equal(unicodeLength(intakeSuggestionTerm('x'.repeat(120), '')), 100);

  assert.equal(deskSuggestionTerm('VPN', '本文'), 'VPN 本文');
  assert.notEqual(deskSuggestionTerm('VPN', '本文A'), deskSuggestionTerm('VPN', '本文B'));
  assert.equal(deskSuggestionTerm('', ' 本文 '), '本文');
  assert.equal(unicodeLength(deskSuggestionTerm('x'.repeat(130), '')), 120);
});

test('composition input is deferred until the committed value', () => {
  assert.equal(isComposingInput({ isComposing: true }), true);
  assert.equal(isComposingInput({ inputType: 'insertCompositionText' }), true);
  assert.equal(isComposingInput({ isComposing: false, inputType: 'insertText' }), false);
  assert.equal(isComposingInput(undefined), false);
});

test('two characters wait 300 ms, three or more wait 200 ms, and fewer do not search', () => {
  const { controller, timers } = harness();
  controller.update('あ');
  assert.equal(timers.active().length, 0);
  assert.equal(controller.term, '');

  controller.update('あい');
  assert.equal(timers.active().length, 1);
  assert.equal(timers.active()[0].delay, 300);

  controller.update('あいう');
  assert.equal(timers.timers[0].cancelled, true);
  assert.equal(timers.active().length, 1);
  assert.equal(timers.active()[0].delay, 200);

  controller.update(' x ');
  assert.equal(timers.active().length, 0);
  assert.equal(controller.term, '');
});

test('the same effective term keeps pending, in-flight and completed suggestions', async () => {
  const { controller, timers, loads, renders, clears } = harness();
  controller.update('VPN');
  const timer = timers.active()[0];
  controller.update(' VPN ');
  assert.equal(timers.active().length, 1);
  assert.equal(timers.active()[0], timer);

  const clearsBeforeRequest = clears.length;
  timers.runLatest();
  await settle();
  assert.equal(loads.length, 1);
  const request = loads[0];
  controller.update('VPN');
  assert.equal(loads.length, 1);
  assert.equal(clears.length, clearsBeforeRequest);

  request.resolve([{ id: 'article-1' }]);
  await settle();
  assert.deepEqual(renders, [{ articles: [{ id: 'article-1' }], term: 'VPN' }]);
  const rendersBefore = renders.length;

  controller.update('VPN');
  assert.equal(loads.length, 1);
  assert.equal(renders.length, rendersBefore);
  assert.equal(clears.length, clearsBeforeRequest);
});

test('a completed empty result is terminal for the same term', async () => {
  const { controller, timers, loads, renders } = harness();
  controller.update('VPN');
  timers.runLatest();
  await settle();
  loads[0].resolve([]);
  await settle();
  assert.deepEqual(renders, [{ articles: [], term: 'VPN' }]);

  controller.update('VPN');
  assert.equal(timers.active().length, 0);
  assert.equal(loads.length, 1);
  assert.equal(renders.length, 1);
});

test('changing the term aborts older work and ignores its late response', async () => {
  const { controller, timers, loads, renders, clears } = harness();
  controller.update('VPN');
  timers.runLatest();
  await settle();
  const first = loads[0];
  const clearsBefore = clears.length;

  controller.update('VPN 設定');
  assert.equal(first.signal.aborted, true);
  assert.ok(clears.length > clearsBefore);
  assert.equal(timers.active()[0].delay, 200);

  timers.runLatest();
  await settle();
  const second = loads[1];
  first.resolve([{ id: 'stale' }]);
  await settle();
  assert.equal(renders.length, 0);

  second.resolve([{ id: 'current' }]);
  await settle();
  assert.deepEqual(renders, [{ articles: [{ id: 'current' }], term: 'VPN 設定' }]);
});

test('a failed request can be retried with the same term without clearing results', async () => {
  const { controller, timers, loads, renders, clears } = harness();
  controller.update('VPN');
  timers.runLatest();
  await settle();
  loads[0].reject(new Error('offline'));
  await settle();
  assert.equal(controller.status, 'failed');
  assert.equal(renders.length, 0);

  const clearsBeforeRetry = clears.length;
  controller.update('VPN');
  assert.equal(timers.active().length, 1);
  assert.equal(timers.active()[0].delay, 200);
  assert.equal(clears.length, clearsBeforeRetry);

  timers.runLatest();
  await settle();
  assert.equal(loads.length, 2);
  loads[1].resolve([{ id: 'retry' }]);
  await settle();
  assert.deepEqual(renders, [{ articles: [{ id: 'retry' }], term: 'VPN' }]);
});

test('reset/close cancels work and a reopened form searches again', async () => {
  const { controller, timers, loads, renders } = harness();
  controller.update('VPN');
  timers.runLatest();
  await settle();
  const request = loads[0];
  controller.reset();
  assert.equal(request.signal.aborted, true);
  request.resolve([{ id: 'stale' }]);
  await settle();
  assert.equal(renders.length, 0);
  assert.equal(timers.active().length, 0);

  controller.destroy();
  controller.update('VPN');
  assert.equal(timers.active().length, 0);

  const reopened = harness();
  reopened.controller.update('VPN');
  assert.equal(reopened.timers.active().length, 1);
  assert.equal(reopened.timers.active()[0].delay, 200);
});

test('a pending timer is cancelled when an entry is reset', () => {
  const { controller, timers, loads } = harness();
  controller.update('VPN');
  const timer = timers.active()[0];
  controller.reset();
  assert.equal(timer.cancelled, true);
  assert.equal(timers.active().length, 0);
  assert.equal(loads.length, 0);
});
