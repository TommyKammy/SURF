// Lazy-loaded automatic reply and transfer settings for #assist. The editors
// share the mode safety preflight: enabling for the first time starts in
// Observe only, and limited approvals are invalidated by a policy revision.
import { api, notify, sessionExpired, setNavigationGuard, state } from '../core.js';
import { escape as e, getLanguage } from '../ui.js';
import { approvedVersion, autoReplyEditor, replyArticle, replyCopy, replyExcluded, replyFrom, replyIssue, replyOptions } from './auto-reply.js';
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
  const excludedHost = form.querySelector('[data-excluded-host]');
  const search = form.querySelector('[data-search]');
  const add = form.querySelector('[data-add]');
  const { candidate, query } = form.elements;
  let choices = data.candidates;
  let searching = false;
  function refreshChoices() {
    candidate.innerHTML = replyOptions(choices, replyFrom(form).articles);
    changed();
  }
  query.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      search.click();
    }
  });
  search.addEventListener('click', async () => {
    searching = true;
    search.textContent = c.searching;
    sync();
    try {
      const result = await api(path + '?q=' + encodeURIComponent(query.value.trim()), { signal });
      if (!form.isConnected || signal.aborted) return;
      // A search must not adopt a newer policy version under an existing draft.
      if (result.version !== data.version) {
        retry.hidden = false;
        return problem(c.conflict);
      }
      choices = result.candidates;
      if (excludedHost) excludedHost.innerHTML = replyExcluded(result.excluded, result.excludedTotal, !result.candidates?.length);
      refreshChoices();
      candidate.focus();
    } catch (error) {
      if (!form.isConnected || signal.aborted) return;
      if (error.status === 401) return sessionExpired();
      problem(c.searchFailed);
    } finally {
      searching = false;
      search.textContent = c.searchButton;
      if (form.isConnected) sync();
    }
  });
  form.addEventListener('click', event => {
    const remove = event.target.closest('[data-remove]');
    if (remove) {
      remove.closest('[data-article]').remove();
      refreshChoices();
      candidate.focus();
    } else if (event.target === add) {
      const selected = choices.find(a => a.id === candidate.value);
      if (!selected || selected.blocked) return;
      // Keep a selected excerpt even when a later search omits it.
      if (!approvedVersion(selected, data)) data.candidates.push(selected);
      list.insertAdjacentHTML('beforeend', replyArticle(selected, selected));
      refreshChoices();
      list.lastElementChild.querySelector('input').focus();
    }
  });
  return {
    sync(draft) {
      search.disabled = searching;
      add.disabled = searching || !candidate.value || draft.articles.length >= 8;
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
    const error = form.querySelector('.form-error');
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
      form.querySelector('.escalation-mode p').textContent = draft.provider === 'off' ? c.offNote
        : draft.provider === 'local' ? c.localNote : c.externalNote;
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
    try {
      const data = await api(path, { signal });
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
