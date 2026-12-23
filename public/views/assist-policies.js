// Lazy-loaded automatic reply and transfer settings for #assist. The editors
// share the mode safety preflight: enabling for the first time starts in
// Observe only, and limited approvals are invalidated by a policy revision.
import { api, notify, sessionExpired, setNavigationGuard, state } from '../core.js';
import { escape as e, getLanguage } from '../ui.js';
import { approvedVersion, autoReplyEditor, replyArticle, replyCandidateList, replyCopy, replyEmptyState, replyFrom, replyIssue, replyKeywordPressed, replyModeCopy, trialResultHTML } from './auto-reply.js';
import { escalationCopy, escalationEditor, policyFrom, policyIssue, routeRow } from './escalation.js';

const lang = () => (getLanguage() === 'en' ? 'en' : 'ja');

export function canLeavePolicies() {
  const hosts = document.querySelectorAll('#escalation, #auto-reply');
  const warnings = [];
  for (const host of hosts) {
    if (host.hasAttribute('aria-busy')) return false;
    if (host.hasAttribute('data-dirty')) warnings.push(host.id === 'escalation' ? escalationCopy().discard : replyCopy().discard);
  }
  return !warnings.length || confirm(warnings.join('\n'));
}

export function mountPolicies(view) {
  if (state.user?.role !== 'admin') return;
  const { signal } = state;
  const unguard = setNavigationGuard(canLeavePolicies);
  signal.addEventListener('abort', unguard, { once: true });
  window.addEventListener('beforeunload', event => {
    if (document.querySelector('#escalation[data-dirty], #auto-reply[data-dirty]')) {
      event.preventDefault();
      event.returnValue = true;
    }
  }, { signal });
  if (view === 'reply' && document.getElementById('auto-reply')) {
    mountPolicy('auto-reply', replyCopy(), autoReplyEditor, replyFrom, replyIssue, bindAutoReply);
  } else if (view === 'transfer' && document.getElementById('escalation')) {
    mountPolicy('escalation', escalationCopy(), escalationEditor, policyFrom, policyIssue, bindEscalation);
  }
}

function bindEscalation({ form, data, c, changed }) {
  const list = form.querySelector('[data-destinations]');
  const add = form.querySelector('[data-add]');
  form.addEventListener('click', event => {
    const remove = event.target.closest('[data-remove]');
    if (remove) {
      remove.closest('[data-destination]').remove();
      changed();
      add.focus();
    } else if (event.target === add) {
      list.insertAdjacentHTML('beforeend', routeRow(data.groups));
      changed();
      list.lastElementChild.querySelector('select').focus();
    }
  });
  const names = (draft) => draft.routes.map(route => data.groups.find(g => g.id === route.groupId)?.name ?? route.groupId);
  return {
    sync(draft) { add.disabled = draft.routes.length >= Math.min(8, data.groups.length); },
    approve(draft, resultingMode) {
      if (draft.provider === 'off') {
        const enabling=(draft.followUp && !data.followUp) || (draft.policyFollowUp && !data.policyFollowUp);
        return enabling ? `${c.followUpStored}\n\n${c.followUpConfirm}` : null;
      }
      const followUp = draft.followUp || draft.policyFollowUp ? c.followUpConfirm + '\n\n' : '';
      const question = resultingMode === 'normal' ? c.confirm : c.saveQuestion;
      return `${followUp}${question}`;
    },
    details(draft) {
      return { method: c[draft.provider], target: names(draft).join(' / ') || c.noTargets };
    },
  };
}

function bindAutoReply({ form, data, c, sync, changed, path, signal, problem, retry }) {
  const list = form.querySelector('[data-articles]');
  const candidateHost = form.querySelector('[data-candidate-host]');
  const emptyHost = form.querySelector('[data-article-empty-host]');
  const search = form.querySelector('[data-search]');
  const query = form.elements.query;
  const trial = form.querySelector('[data-trial]');
  const trialHost = form.querySelector('[data-trial-result]');
  const trialFieldError = form.querySelector('[data-trial-fields-error]');
  let choices = data.candidates ?? [];
  let excluded = data.excluded ?? [];
  let excludedTotal = data.excludedTotal ?? excluded.length;
  const focusArticle = data.focusArticle ?? '';
  const focusMissing = Boolean(data.focusMissing ?? (focusArticle
    && !(data.articles ?? []).some(item => item.id === focusArticle)
    && !(data.candidates ?? []).some(item => item.id === focusArticle)
    && !(data.excluded ?? []).some(item => item.id === focusArticle)));
  let searching = false;
  let searchSequence = 0;
  let searchTimer;
  let composing = false;
  let lastQuery = '';
  let trialSequence = 0;
  let trialBusy = false;
  let trialSuggestions = [];
  const draft = () => replyFrom(form);

  function renderCandidateList(current = draft()) {
    if (candidateHost) {
      candidateHost.innerHTML = replyCandidateList(choices, current.articles, excluded, excludedTotal, focusArticle, focusMissing);
    }
    const empty = replyEmptyState(choices, current.articles, lastQuery);
    if (emptyHost) emptyHost.innerHTML = empty;
    const showGuides = empty === '';
    for (const selector of ['[data-article-hint]', '[data-article-guide]']) {
      const guide = form.querySelector(selector);
      if (guide) guide.hidden = !showGuides;
    }
  }
  function refreshChoices() {
    renderCandidateList();
    changed();
  }
  function updateSteps(current) {
    const count = current.articles.length;
    const keywordCompact = form.querySelector('[data-step-compact="keywords"]');
    const keywordBody = form.querySelector('[data-step-body="keywords"]');
    if (keywordCompact) keywordCompact.hidden = count > 0;
    if (keywordBody) keywordBody.hidden = count === 0;
    const methodVisible = count > 0 || data.provider !== 'off' || (data.articles?.length ?? 0) > 0;
    const methodCompact = form.querySelector('[data-step-compact="method"]');
    const methodBody = form.querySelector('[data-step-body="method"]');
    if (methodCompact) methodCompact.hidden = methodVisible;
    if (methodBody) methodBody.hidden = !methodVisible;
  }
  function updateDuplicates() {
    const entries = [...form.querySelectorAll('[data-article]')].map(row => {
      const input = row.querySelector('input');
      return {
        row, input,
        key: String(input?.value ?? '').normalize('NFKC').trim().toLowerCase(),
        title: row.dataset.title || row.dataset.article || '',
      };
    });
    for (const entry of entries) {
      const message = entry.row.querySelector('[data-duplicate]');
      if (!message || !entry.input) continue;
      const others = entry.key ? entries.filter(other => other !== entry && other.key === entry.key) : [];
      if (!others.length) {
        message.hidden = true;
        message.textContent = '';
        entry.input.removeAttribute('aria-invalid');
        continue;
      }
      message.hidden = false;
      message.textContent = others.map(other => c.duplicateKeyword
        .replace('{keyword}', entry.input.value.trim())
        .replace('{title}', other.title)).join(' ');
      entry.input.setAttribute('aria-invalid', 'true');
    }
  }
  function updateKeywordState() {
    for (const row of form.querySelectorAll('[data-article]')) {
      const input = row.querySelector('input');
      if (!input) continue;
      for (const button of row.querySelectorAll('[data-keyword]')) {
        button.setAttribute('aria-pressed', String(replyKeywordPressed(input.value, button.dataset.keyword)));
      }
    }
    updateDuplicates();
  }
  function invalidateTrial() {
    trialSequence += 1;
    if (trialBusy) {
      trialBusy = false;
      if (trial) trial.textContent = c.trialRun;
    }
    if (trialHost) {
      trialHost.hidden = true;
      trialHost.innerHTML = '';
    }
    trialSuggestions = [];
  }
  function focusStep(step) {
    const targets = {
      articles: '#reply-articles', keywords: '#reply-keywords',
      trial: '#reply-trial', method: '#reply-method',
    };
    const section = form.querySelector(targets[step] ?? targets.articles);
    if (!section) return;
    section.scrollIntoView({ block: 'start' });
    const control = step === 'articles' ? query
      : step === 'trial' ? form.elements.title
        : section.querySelector('input, select, button:not([disabled]), a');
    control?.focus?.({ preventScroll: true });
  }

  async function runSearch() {
    const sequence = ++searchSequence;
    const term = query.value.trim();
    searching = true;
    search.textContent = c.searching;
    search.disabled = true;
    sync();
    try {
      const result = await api(path + '?q=' + encodeURIComponent(term), { signal });
      if (!form.isConnected || signal.aborted || sequence !== searchSequence) return;
      // A search must not adopt a newer policy version under an existing draft.
      if (result.version !== data.version) {
        retry.hidden = false;
        return problem(c.conflict);
      }
      choices = result.candidates ?? [];
      excluded = result.excluded ?? [];
      excludedTotal = result.excludedTotal ?? excluded.length;
      lastQuery = term;
      for (const item of choices) {
        const index = data.candidates.findIndex(a => a.id === item.id && a.version === item.version);
        if (index >= 0) data.candidates[index] = item;
        else data.candidates.push(item);
      }
      renderCandidateList();
      changed();
    } catch (error) {
      if (!form.isConnected || signal.aborted || sequence !== searchSequence) return;
      if (error.status === 401) return sessionExpired();
      problem(c.searchFailed);
    } finally {
      if (sequence === searchSequence) {
        searching = false;
        search.textContent = c.searchButton;
        if (form.isConnected) sync();
      }
    }
  }

  async function runTrial() {
    if (!trialHost) return;
    const current = draft();
    const title = String(form.elements.title?.value ?? '').trim();
    const description = String(form.elements.description?.value ?? '').trim();
    const reveal = () => {
      trialHost.hidden = false;
      trialHost.scrollIntoView?.({ block: 'nearest' });
    };
    const showError = (message) => {
      trialSuggestions = [];
      trialHost.innerHTML = `<p class="form-error" role="alert">${e(message)}</p>`;
      reveal();
    };
    if (!title || !description) {
      trialHost.hidden = true;
      trialHost.innerHTML = '';
      if (trialFieldError) {
        trialFieldError.textContent = c.trialValidation;
        trialFieldError.hidden = false;
      }
      form.elements[!title ? 'title' : 'description']?.focus();
      return;
    }
    if (trialFieldError) {
      trialFieldError.hidden = true;
      trialFieldError.textContent = '';
    }
    const sequence = ++trialSequence;
    trialBusy = true;
    trial.textContent = c.trialRunning;
    sync();
    const payload = {
      title, description,
      kind: form.elements.kind.value,
      category: form.elements.category.value,
      priority: Number(form.elements.priority.value),
      articles: current.articles,
    };
    try {
      const result = await api('assist/auto-reply-trial', { method: 'POST', payload, signal });
      if (!form.isConnected || signal.aborted || sequence !== trialSequence) return;
      trialSuggestions = Array.isArray(result.suggestions) ? result.suggestions : [];
      trialHost.innerHTML = trialResultHTML(result);
      reveal();
    } catch (error) {
      if (!form.isConnected || signal.aborted || sequence !== trialSequence) return;
      if (error.status === 401) return sessionExpired();
      showError(error?.status === 400 && lang() === 'ja' ? error.message : c.trialFailed);
    } finally {
      if (sequence === trialSequence) {
        trialBusy = false;
        if (form.isConnected) {
          trial.textContent = c.trialRun;
          sync();
        }
      }
    }
  }

  form.addEventListener('click', event => {
    const remove = event.target.closest('[data-remove]');
    if (remove) {
      remove.closest('[data-article]')?.remove();
      invalidateTrial();
      updateKeywordState();
      refreshChoices();
      query.focus();
      return;
    }
    const add = event.target.closest('[data-add]');
    if (add) {
      if (add.disabled || draft().articles.length >= 8) return;
      const version = Number(add.dataset.version);
      const selected = choices.find(a => a.id === add.dataset.id && a.version === version)
        ?? data.candidates.find(a => a.id === add.dataset.id && a.version === version);
      if (!selected || selected.blocked) return;
      // Keep a selected excerpt even when a later search omits it.
      if (!approvedVersion(selected, data)) data.candidates.push(selected);
      list.insertAdjacentHTML('beforeend', replyArticle({ ...selected, keyword: '' }, selected, selected));
      invalidateTrial();
      updateKeywordState();
      refreshChoices();
      list.lastElementChild?.querySelector('input')?.focus();
      return;
    }
    const trialAdd = event.target.closest('[data-trial-add]');
    if (trialAdd) {
      const current = draft();
      if (current.articles.length >= 8) return;
      const id = trialAdd.dataset.id ?? '';
      const version = Number(trialAdd.dataset.version);
      const suggestion = trialSuggestions.find(item => item.id === id && item.version === version);
      const keyword = suggestion?.keyword ?? trialAdd.dataset.keyword ?? '';
      const excerpt = suggestion?.excerpt ?? trialAdd.dataset.excerpt ?? '';
      if (!id || current.articles.some(item => item.id === id && item.version === version)) return;
      const existing = choices.find(a => a.id === id && a.version === version)
        ?? data.candidates.find(a => a.id === id && a.version === version);
      const candidate = existing
        ? {
          ...existing,
          keywords: Array.isArray(existing.keywords) && existing.keywords.length
            ? existing.keywords
            : (keyword ? [keyword] : []),
          body: existing.body || excerpt,
        }
        : {
          id, version, title: trialAdd.dataset.title ?? id,
          keywords: keyword ? [keyword] : [], body: excerpt,
        };
      if (!Array.isArray(data.candidates)) data.candidates = [];
      const stored = data.candidates.findIndex(a => a.id === id && a.version === version);
      if (stored >= 0) data.candidates[stored] = candidate;
      else data.candidates.push(candidate);
      choices = choices.map(item => item.id === id && item.version === version ? candidate : item);
      list.insertAdjacentHTML('beforeend', replyArticle({ ...candidate, keyword }, candidate, candidate));
      invalidateTrial();
      updateKeywordState();
      refreshChoices();
      list.lastElementChild?.querySelector('input')?.focus();
      return;
    }
    const keyword = event.target.closest('[data-keyword]');
    if (keyword) {
      const row = keyword.closest('[data-article]');
      const input = row?.querySelector('input');
      if (!input) return;
      input.value = keyword.dataset.keyword ?? '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      updateKeywordState();
      return;
    }
    const focusLink = event.target.closest('[data-trial-focus]');
    if (focusLink) {
      event.preventDefault();
      focusStep(focusLink.dataset.trialFocus);
      return;
    }
    if (event.target === search) {
      clearTimeout(searchTimer);
      void runSearch();
      return;
    }
    if (event.target === trial) {
      void runTrial();
    }
  });
  query.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing && !composing) {
      event.preventDefault();
      event.stopPropagation();
      clearTimeout(searchTimer);
      void runSearch();
    }
  });
  form.addEventListener('keydown', event => {
    // Enter must never submit the settings form from a single-line input.
    if (event.key === 'Enter' && !event.isComposing && event.target?.tagName === 'INPUT') {
      event.preventDefault();
    }
  });
  const scheduleSearch = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (form.isConnected && !signal.aborted) void runSearch();
    }, 200);
  };
  query.addEventListener('compositionstart', () => {
    composing = true;
    clearTimeout(searchTimer);
  });
  query.addEventListener('compositionend', () => {
    composing = false;
    scheduleSearch();
  });
  query.addEventListener('input', event => {
    if (composing || event.isComposing) {
      clearTimeout(searchTimer);
      return;
    }
    scheduleSearch();
  });
  form.addEventListener('input', event => {
    invalidateTrial();
    if (event.target.closest?.('[data-trial-fields]') && trialFieldError) {
      trialFieldError.hidden = true;
      trialFieldError.textContent = '';
    }
    if (event.target.closest?.('[data-article]')) updateKeywordState();
  });
  form.addEventListener('change', () => invalidateTrial());
  updateKeywordState();
  return {
    sync(current) {
      search.disabled = searching;
      search.textContent = searching ? c.searching : c.searchButton;
      for (const add of form.querySelectorAll('[data-add]')) {
        add.disabled = searching || current.articles.length >= 8;
      }
      if (trial) {
        trial.disabled = trialBusy;
        trial.textContent = trialBusy ? c.trialRunning : c.trialRun;
      }
      updateSteps(current);
    },
    approve(draft, resultingMode) {
      const approved = draft.articles.filter(a => {
        if (draft.provider !== 'off') return true;
        return !data.articles.some(previous => previous.id === a.id && previous.version === a.version && previous.keyword === a.keyword);
      });
      if (!approved.length) return null;
      return resultingMode === 'normal' ? (draft.provider === 'off' ? c.approve : c.confirm) : c.saveQuestion;
    },
    details(draft) {
      const target = draft.articles.map(a => {
        const approved = approvedVersion(a, data);
        return `${approved?.title ?? a.id} v${a.version} · ${a.keyword}`;
      }).join(' / ') || c.noTargets;
      return { method: c[draft.provider], target };
    },
  };
}

function mountPolicy(id, c, editor, read, validate, bind) {
  const host = document.getElementById(id);
  if (!host) return;
  const path = 'assist/' + id;
  const { signal } = state;
  const summary = host.querySelector('[data-current]');
  const body = host.querySelector('[data-policy]');

  function edit(data) {
    body.innerHTML = editor(data);
    const form = body.querySelector('form');
    const save = form.querySelector('[type="submit"]');
    const retry = form.querySelector('[data-reload]');
    const error = form.querySelector('[data-policy-error]') ?? form.querySelector('.form-error');
    const initial = JSON.stringify(read(form));
    const current = form.elements.provider.selectedOptions[0].textContent
      + (data.suspended ? ' · ' + c.suspended + ' ' + data.suspended : '')
      + (data.provider !== 'off' && data.followUp === true ? ' / ' + c.followUpStatus : '')
      + (data.provider !== 'off' && data.policyFollowUp ? ' / ' + c.policyStatus : '');
    let last;
    const controls = bind({ form, data, c, sync, changed, path, signal, problem, retry });
    function changed() {
      // Keep conflict and uncertain-save notices until the user retries or
      // reloads. Other validation messages refer to the previous inputs.
      if (retry.hidden) error.hidden = true;
      sync();
    }
    function sync() {
      if (host.hasAttribute('aria-busy') && form.elements.provider.disabled) return;
      const draft = read(form);
      const dirty = JSON.stringify(draft) !== initial;
      host.toggleAttribute('data-dirty', dirty);
      summary.textContent = (retry.hidden ? current : c.check) + (dirty ? ' · ' + c.dirty : '');
      save.disabled = !dirty;
      controls.sync(draft);
      if (id === 'auto-reply') {
        const modeCopy = replyModeCopy(draft.provider,
          draft.provider === 'local' || data.providers.includes(draft.provider), {
          mode: data.operatingMode, active: Boolean(data.replyEffective),
        });
        const note = form.querySelector('[data-method-note]') ?? form.querySelector('.escalation-mode p');
        if (note) note.textContent = modeCopy.note;
        const effect = form.querySelector('[data-save-effect]');
        if (effect) effect.textContent = modeCopy.effect;
      } else {
        form.querySelector('.escalation-mode p').textContent = draft.provider === 'off' ? c.offNote
          : draft.provider === 'local' ? c.localNote : c.externalNote;
      }
    }
    function problem(message) {
      error.hidden = false;
      error.textContent = message;
      error.tabIndex = -1;
      error.focus();
    }
    sync();
    form.addEventListener('input', changed);
    form.addEventListener('change', changed);
    retry.addEventListener('click', () => {
      if (!host.hasAttribute('data-dirty') || confirm(c.discard)) void load();
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      event.stopPropagation();
      if (host.hasAttribute('aria-busy') || save.disabled) return;
      const draft = read(form);
      const issue = validate(draft, data);
      if (issue) return problem(issue);
      error.hidden = true;
      host.setAttribute('aria-busy', 'true');
      for (const control of form.elements) control.disabled = true;
      let switchedToShadow = false;
      let limitedSaved = false;
      try {
        let mode = null;
        try {
          mode = await api('assist/mode', { signal });
        } catch (err) {
          if (signal.aborted) return;
          if (err.status === 401) return sessionExpired();
          if (draft.provider !== 'off') {
            problem(c.modeUnavailable);
            return;
          }
        }
        if (!mode && draft.provider !== 'off') {
          problem(c.modeUnavailable);
          return;
        }
        const featureEffective = id === 'auto-reply' ? (mode?.effectiveReply ?? 'off') : (mode?.effectiveRouting ?? 'off');
        const firstEnable = Boolean(mode && mode.mode === 'normal' && featureEffective === 'off' && draft.provider !== 'off');
        const willShadow = firstEnable;
        const resultingMode = willShadow ? 'shadow' : (mode?.mode ?? null);
        const featureActive = Boolean(mode && mode.mode === 'limited' && featureEffective !== 'off');
        const existing = controls.approve(draft, resultingMode);
        const details = controls.details(draft);
        const lines = [];
        if (existing) lines.push(existing);
        if (details) {
          lines.push(`${c.methodLabel}: ${details.method}`);
          lines.push(`${c.targetLabel}: ${details.target}`);
        }
        if (mode) {
          if (featureActive) {
            lines.push(c.limitedWarning);
          } else if (willShadow) {
            lines.push(c.behaviorFirstShadow);
            const others = [];
            if ((mode.effectiveReply ?? 'off') !== 'off') others.push(c.featureReply);
            if ((mode.effectiveRouting ?? 'off') !== 'off') others.push(c.featureRouting);
            if (mode.policyAutoReply) others.push(c.featurePolicy);
            if (others.length) lines.push(c.firstEnableOthers.replace('{features}', others.join(' / ')));
          } else if (draft.provider === 'off') {
            lines.push(c.behaviorOff);
          } else if (mode.mode === 'normal') {
            lines.push(c.behaviorNormal);
          } else if (mode.mode === 'shadow') {
            lines.push(c.behaviorShadow);
          } else if (mode.mode === 'paused') {
            lines.push(c.behaviorPaused);
          } else if (mode.mode === 'limited') {
            lines.push(c.behaviorLimitedInactive);
          }
        } else if (draft.provider === 'off') {
          lines.push(c.behaviorOff);
        }
        if (existing || willShadow || featureActive) {
          if (!confirm(lines.join('\n\n'))) return;
        }
        if (willShadow) {
          try {
            await api('assist/mode', {
              method: 'PUT', payload: { version: Number(mode.version), mode: 'shadow' },
              operation: crypto.randomUUID(), signal,
            });
            switchedToShadow = true;
          } catch (err) {
            if (signal.aborted) return;
            if (err.status === 401) return sessionExpired();
            const unknown = !err.status || err.status >= 500;
            problem(err.status === 409 ? c.modeSwitchConflict : unknown ? c.modeSwitchUnknown : c.modeSwitchFailed);
            return;
          }
        }
        if (featureActive) limitedSaved = true;
        const payload = { version: data.version, ...draft };
        const fingerprint = JSON.stringify(payload);
        if (last?.fingerprint !== fingerprint) last = { fingerprint, operation: crypto.randomUUID() };
        try {
          const result = await api(path, { method: 'PUT', payload, operation: last.operation, signal });
          if (signal.aborted) return;
          edit(result);
          if (limitedSaved) {
            const guide = document.createElement('p');
            guide.className = 'improvement-note';
            guide.dataset.reapprovalGuide = '';
            guide.innerHTML = `${e(c.limitedGuide)} <a href="#assist">${e(c.reapproveLink)}</a>`;
            body.appendChild(guide);
          }
          host.querySelector('summary').focus({ preventScroll: true });
          notify(c.saved);
        } catch (err) {
          if (signal.aborted) return;
          if (err.status === 401) return sessionExpired();
          const unknown = !err.status || err.status >= 500;
          retry.hidden = !unknown && err.status !== 409 && err.status !== 400;
          if (switchedToShadow) {
            problem(`${c.shadowSavedButFailed}${err.status === 409 ? ' ' + c.conflict : unknown ? ' ' + c.unknown : ''}`);
          } else {
            problem(err.status === 409 ? c.conflict : unknown ? c.unknown
              : err.status === 400 && lang() === 'ja' ? err.message : c.saveError);
          }
        }
      } finally {
        host.removeAttribute('aria-busy');
        if (form.isConnected) {
          for (const control of form.elements) control.disabled = false;
          sync();
        }
      }
    });
  }

  async function load() {
    summary.textContent = c.loading;
    host.removeAttribute('data-dirty');
    body.replaceChildren();
    const focusArticle = id === 'auto-reply' ? state.params.get('article') : null;
    try {
      const data = await api(path + (focusArticle ? '?article=' + encodeURIComponent(focusArticle) : ''), { signal });
      if (!signal.aborted) edit(data);
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 401) return sessionExpired();
      summary.textContent = c.failed;
      body.innerHTML = `<div class="padded"><button type="button" class="button secondary">${c.retry}</button></div>`;
      body.querySelector('button').addEventListener('click', load, { once: true });
    }
  }
  void load();
}
