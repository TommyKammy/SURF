// Dedicated AI Operations hub (#assist). Consolidates status, automatic
// reply/transfer settings, observation results and reports under one menu.
import { api, closeDetail, errorMessage, refreshChrome, sessionExpired, setHash, state, update } from '../core.js';
import { submit } from '../submit.js';
import { escape as e, getLanguage, t } from '../ui.js';
import { errorSlot, header } from '../views/common.js';
import { assistTabs } from '../views/assist-tabs.js';
import { assistCopy, assistState } from '../views/assist-state.js';
import { localizeOperations } from '../operations-labels.js';

const lang = () => (getLanguage() === 'en' ? 'en' : 'ja');
const pageCopy = {
  ja: {
    replyTitle: '自動返信',
    replyIntro: '自動一次返信の方式と対象記事を設定します。',
    replyGuide: '規程の条文ごとの自動返信の許可は',
    replyGuideLink: '社内規程',
    replyGuideSuffix: 'で設定します。',
    transferTitle: '自動転送',
    transferIntro: '自動エスカレーションの転送先と判定方法を設定します。',
  },
  en: {
    replyTitle: 'Automatic replies',
    replyIntro: 'Configure the automatic first reply method and target articles.',
    replyGuide: 'Clause-level automatic reply permissions are configured in',
    replyGuideLink: 'Internal policies',
    replyGuideSuffix: '.',
    transferTitle: 'Automatic transfers',
    transferIntro: 'Configure automatic escalation destinations and the decision method.',
  },
};
const providerLabels = { off: '停止（off）', local: 'ローカル（社内検索）', openai: 'OpenAI', 'opencode-go': 'OpenCode Go' };
const providerLabel = (id) => providerLabels[id] ?? id;

const checklistCopy = {
  ja: {
    title: '自動返信を始める',
    intro: '設定と観測の状態から、次に行うことを確認できます。',
    progress: '必須 {done} / 3 完了',
    done: '完了', todo: '未完了', optional: '任意', review: '確認',
    items: {
      articles: '返信に使う記事を選ぶ',
      method: '判定方法を選ぶ',
      trial: '問い合わせ例で試す',
      observe: '観測を始める',
      scope: '観測結果を確認して範囲を決める',
    },
    itemNotes: {
      articles: '全社公開の記事を選び、キーワードと抜粋を確認します。',
      methodDone: '保存済みの判定方法が利用できる状態です。',
      methodTodo: '判定方法を選んで保存してください。',
      trial: '任意です。編集中の内容で返信候補になるか確認できます。',
      observe: '観測のみにすると、判定だけを記録し、依頼者へは送信しません。',
      scope: '一致した事例を確認し、限定運用で承認する範囲を決めます。',
    },
    links: {
      articles: '記事を選ぶ', method: '判定方法を選ぶ', trial: '問い合わせ例で試す',
      observe: '観測を始める', scope: '観測結果を確認して範囲を決める',
    },
    matched: '一致 {n} 件',
    matchedPending: '一致件数は観測結果で確認',
    noMatched: 'まだ一致した事例はありません',
    stopped: '停止中は既存の停止理由を確認してから再開してください。',
    stoppedSummary: '自動返信を始める（停止理由を確認）',
    otherSummary: '自動返信を始める（自動転送・規程返信のみ動作中）',
    otherNote: '自動転送や規程返信だけが動作しています。展開して自動返信の準備状況を確認できます。',
  },
  en: {
    title: 'Start automatic replies',
    intro: 'See what to do next from the current settings and observation state.',
    progress: 'Required {done} / 3 complete',
    done: 'Complete', todo: 'Incomplete', optional: 'Optional', review: 'Review',
    items: {
      articles: 'Choose articles for replies',
      method: 'Choose a decision method',
      trial: 'Try an example inquiry',
      observe: 'Start observing',
      scope: 'Review observation results and decide the scope',
    },
    itemNotes: {
      articles: 'Select company-wide published articles and check their keywords and excerpts.',
      methodDone: 'The saved decision method is available.',
      methodTodo: 'Choose and save a decision method.',
      trial: 'Optional. Check whether the current unsaved content becomes a reply candidate.',
      observe: 'Observe only records decisions and sends nothing to requesters.',
      scope: 'Review matching cases and decide which scope to approve for limited operation.',
    },
    links: {
      articles: 'Choose articles', method: 'Choose a method', trial: 'Try an example inquiry',
      observe: 'Start observing', scope: 'Review results and decide the scope',
    },
    matched: '{n} matched',
    matchedPending: 'Check observation results for the matched count',
    noMatched: 'No matching case yet',
    stopped: 'Check the existing stop reason before resuming.',
    stoppedSummary: 'Start automatic replies (check the stop reason)',
    otherSummary: 'Start automatic replies (only transfers or policy replies are running)',
    otherNote: 'Only automatic transfers or policy replies are running. Expand to check automatic reply readiness.',
  },
};

function checklistPanel({ stateInfo, mode, shadowCounts }) {
  const c = checklistCopy[getLanguage() === 'en' ? 'en' : 'ja'];
  const rawMode = stateInfo.rawMode;
  const replyArticles = Number(mode.replyArticles ?? 0);
  const articlesDone = replyArticles > 0;
  const methodDone = Boolean(stateInfo.ready.reply);
  const observeDone = rawMode === 'shadow' && Boolean(stateInfo.ready.reply);
  const done = [articlesDone, methodDone, observeDone].filter(Boolean).length;
  const stopped = stateInfo.stage === 'paused' || stateInfo.needsApproval;
  const otherOnly = (stateInfo.activeRouting || stateInfo.activePolicy) && !stateInfo.activeReply;
  const collapsed = stopped || otherOnly;
  const matched = shadowCounts && typeof shadowCounts.replyMatched === 'number' ? shadowCounts.replyMatched : null;
  const item = (id, complete, statusText, note) => `<li class="assist-checklist-item" data-checklist-item="${id}" data-done="${complete === null ? 'na' : String(complete)}">
      <div class="assist-checklist-row"><strong>${e(c.items[id])}</strong><span class="badge${complete === null ? ' pending' : complete ? ' resolved' : ''}">${e(statusText)}</span></div>
      <p class="muted">${e(note)}</p>
    </li>`;
  const scopeStatus = matched === null ? c.review : c.matched.replace('{n}', String(matched));
  const next = stopped ? ''
    : !articlesDone ? `<a class="button primary" data-checklist-next="articles" href="#assist?view=reply">${e(c.links.articles)}</a>`
      : !methodDone ? `<a class="button primary" data-checklist-next="method" href="#assist?view=reply">${e(c.links.method)}</a>`
        : !observeDone ? `<button type="button" class="button primary" data-checklist-next="observe" data-action="assist-hub-observe">${e(c.links.observe)}</button>`
          : `<a class="button primary" data-checklist-next="scope" href="#assist?view=shadow">${e(c.links.scope)}</a>`;
  const body = `<ol class="assist-checklist" data-assist-checklist>
      ${item('articles', articlesDone, articlesDone ? c.done : c.todo, c.itemNotes.articles)}
      ${item('method', methodDone, methodDone ? c.done : c.todo, methodDone ? c.itemNotes.methodDone : c.itemNotes.methodTodo)}
      ${item('trial', null, c.optional, c.itemNotes.trial)}
      ${item('observe', observeDone, observeDone ? c.done : c.todo, c.itemNotes.observe)}
      ${item('scope', null, scopeStatus, c.itemNotes.scope)}
    </ol>
    ${stopped ? `<p class="copilot-caution" data-checklist-stopped>${e(c.stopped)}</p>` : ''}
    ${otherOnly && !stopped ? `<p class="muted" data-checklist-other>${e(c.otherNote)}</p>` : ''}
    ${next ? `<div class="form-actions">${next}</div>` : ''}`;
  const progress = `<p class="muted" data-checklist-progress>${e(c.progress.replace('{done}', String(done)))}</p>`;
  const state = stopped ? 'stopped' : otherOnly ? 'other' : observeDone ? 'observed' : 'preparing';
  if (collapsed) {
    return `<details class="card padded assist-hub-card assist-checklist-card" data-assist-reply-start data-checklist-state="${state}">
      <summary><strong>${e(stopped ? c.stoppedSummary : c.otherSummary)}</strong> ${progress}</summary>
      <div class="assist-checklist-body"><p class="muted">${e(c.intro)}</p>${body}</div>
    </details>`;
  }
  return `<section class="card padded assist-hub-card assist-checklist-card" data-assist-reply-start data-checklist-state="${state}">
    <div class="assist-checklist-heading"><div><h2>${e(c.title)}</h2><p class="muted">${e(c.intro)}</p></div>${progress}</div>
    ${body}
  </section>`;
}

function fill(key, values) {
  let text = t(key);
  for (const [name, value] of Object.entries(values ?? {})) text = text.split('{' + name + '}').join(String(value));
  return text;
}

function copilotCard() {
  return `<section class="card padded assist-hub-card" data-assist-hub-copilot>
    <div class="assist-row"><h2>${e(t('担当者コパイロット'))}</h2><span class="badge resolved">${e(t('有効'))}</span></div>
    <p>${e(t('全チャネル・全優先度・会社別受付対応 / 記事・規程・類似解決の読取専用提案'))}</p>
    <p class="muted">${e(t('チケット詳細の「コパイロット支援」から、記事・規程・類似解決と確認質問を確認できます。'))}</p>
  </section>`;
}

function gapsCard() {
  return `<section class="card padded assist-hub-card" data-assist-hub-gaps>
    <h2>${e(t('ナレッジ改善'))}</h2>
    <p>${e(t('直近30日の問い合わせから記事の改善候補を確認します。'))}</p>
    <p><a class="button secondary" href="#assist?view=gaps">${e(t('ナレッジ改善を開く'))}</a></p>
    <p class="muted">${e(t('自動返信・自動転送のモードは管理者が管理します。'))}</p>
  </section>`;
}

function companyDisabled(tabs) {
  return header('AI 運用', '担当者コパイロットと自動対応の状態を確認します。') + tabs +
    `<section class="card padded" data-ai-company-notice>
      <h2>${e(t('自律自動返信・自動転送'))}</h2>
      <p>${e(t('会社別構造化受付モードでは自動返信・自動転送は無効です（担当者コパイロットが全チケットで動作します）。'))}</p>
      <p><a class="button secondary" href="#assist">${e(t('AI 運用に戻る'))}</a></p>
    </section>`;
}

function rewriteTabGaps(params) {
  const next = new URLSearchParams();
  let hasView = false;
  for (const [key, value] of params) {
    if (key === 'tab') {
      if (!hasView) { next.append('view', 'gaps'); hasView = true; }
    } else if (key === 'view') {
      if (!hasView) { next.append('view', 'gaps'); hasView = true; }
    } else {
      next.append(key, value);
    }
  }
  if (!hasView) next.set('view', 'gaps');
  return next;
}

async function renderHome(tabs, role, companyIntake) {
  const { signal } = state;
  const top = header('AI 運用', '担当者コパイロットと自動対応の状態を確認します。',
    `<button class="button secondary" data-action="assist-hub-refresh">${e(t('更新'))}</button>`) + tabs;
  if (role === 'agent') {
    return top + copilotCard() + gapsCard();
  }
  if (companyIntake) {
    const automation = `<section class="card padded assist-hub-card" data-assist-hub-automation>
      <div class="assist-row assist-hub-heading"><h2>${e(t('自律自動返信・自動転送'))}</h2><div class="assist-hub-heading-actions"><span class="badge rejected">${e(t('無効'))}</span></div></div>
      <p data-assist-hub-company-note>${e(t('会社別構造化受付モードでは自動返信・自動転送は無効です（担当者コパイロットが全チケットで動作します）。'))}</p>
      <p><a href="#policies">${e(t('社内規程'))}</a></p>
    </section>`;
    return top + automation + copilotCard();
  }
  const [mode, monitor] = await Promise.all([
    api('assist/mode', { signal }), api('reports/monitor?page=1', { signal }),
  ]);
  if (signal.aborted) return null;
  const stateInfo = assistState(mode, monitor);
  const runningReply = stateInfo.activeReply && !stateInfo.needsApproval
    && ['normal', 'limited'].includes(stateInfo.rawMode);
  let shadowCounts = null;
  if (!runningReply) {
    try {
      const shadow = await api('reports/shadow?result=all', { signal });
      if (signal.aborted) return null;
      shadowCounts = shadow?.counts ?? null;
    } catch (error) {
      if (signal.aborted) return null;
      if (error.status === 401) throw error;
      shadowCounts = null;
    }
  }
  const checklist = runningReply ? '' : checklistPanel({ stateInfo, mode, shadowCounts });
  const copy = assistCopy();
  const rawMode = stateInfo.rawMode;
  const replyProvider = mode.reply ?? 'off';
  const routingProvider = mode.routing ?? 'off';
  const replyArticles = Number(mode.replyArticles ?? 0);
  const routingRoutes = Number(mode.routingRoutes ?? 0);
  const activeReply = stateInfo.activeReply;
  const activeRouting = stateInfo.activeRouting;
  const activePolicy = stateInfo.activePolicy;
  const needsApproval = stateInfo.needsApproval;
  const stage = stateInfo.stage;
  const displayMode = copy.mode[stage];
  const options = ['normal', 'shadow', 'paused'].filter((id) => id !== rawMode && !(needsApproval && id === 'normal'));
  const warning = needsApproval
    ? `<p class="copilot-caution" role="alert" data-assist-hub-stop>${e(t('限定運用は自動停止中です。原因を確認して再承認してください。'))} <a href="#assist?view=monitor">${e(t('運用品質'))}</a></p>`
    : '';
  const inactive = stage === 'unset'
    ? `<p class="copilot-caution" role="note" data-assist-hub-inactive>${e(t('有効にするには自動返信・自動転送の設定を行ってください。'))} <a href="#assist?view=reply">${e(t('自動返信の設定'))}</a> · <a href="#assist?view=transfer">${e(t('自動転送の設定'))}</a></p>`
    : stage === 'inactive'
      ? `<p class="copilot-caution" role="note" data-assist-hub-inactive>${e(copy.reason[stateInfo.reason])}</p>`
      : '';
  const badge = stage === 'paused'
    ? `<span class="badge pending" data-assist-hub-status="paused">${e(copy.mode.paused)}</span>`
    : needsApproval
      ? `<span class="badge rejected" data-assist-hub-status="stopped">${e(copy.status.stopped)}</span>`
      : stage === 'unset' || stage === 'inactive'
        ? `<span class="badge rejected" data-assist-hub-status="inactive">${e(copy.mode[stage])}</span>`
        : stage === 'shadow'
          ? `<span class="badge pending" data-assist-hub-status="shadow">${e(copy.mode.shadow)}</span>`
          : stage === 'limited'
            ? `<span class="badge pending" data-assist-hub-status="active">${e(copy.mode.limited)}</span>`
            : `<span class="badge resolved" data-assist-hub-status="active">${e(copy.mode.normal)}</span>`;
  const stages = ['paused', 'shadow', 'limited', 'normal'];
  const stageList = `<ol class="assist-stages" data-assist-hub-stages>${stages.map((id) =>
    `<li data-stage="${id}"${stateInfo.currentStage === id ? ' aria-current="step"' : ''}>${e(copy.stage[id])}</li>`).join('')}</ol>`;
  const effect = `<p class="muted" data-assist-hub-effect>${e(copy.effect[stateInfo.effect])}</p>`;
  const replyValue = fill('{provider}（承認記事 {count} 件）', { provider: t(providerLabel(replyProvider)), count: replyArticles })
    + (replyProvider !== 'off' && !activeReply && rawMode !== 'paused' ? ' · ' + t('現在未適用') : '');
  const routingValue = fill('{provider}（転送先 {count} 件）', { provider: t(providerLabel(routingProvider)), count: routingRoutes })
    + (routingProvider !== 'off' && !activeRouting && rawMode !== 'paused' ? ' · ' + t('現在未適用') : '');
  const policyValue = t(activePolicy ? '有効' : '停止');
  const form = `<form id="assist-hub-mode" class="filters assist-hub-mode"
      data-current-mode="${e(rawMode)}" data-reply="${stateInfo.ready.reply ? '1' : '0'}"
      data-routing="${stateInfo.ready.routing ? '1' : '0'}" data-policy="${stateInfo.ready.policy ? '1' : '0'}">
    <input type="hidden" name="version" value="${e(mode.version)}">
    <label>${e(t('モードを変更'))}<select name="mode" required><option value="">—</option>${
      options.map((id) => `<option value="${id}">${e(copy.mode[id])}</option>`).join('')
    }</select></label>
    <button type="submit" class="button secondary">${e(t('変更する'))}</button>${errorSlot}
  </form>`;
  const stopButton = rawMode !== 'paused'
    ? `<button type="button" class="button danger" data-action="assist-hub-stop" data-version="${e(mode.version)}">${e(t('緊急停止'))}</button>`
    : '';
  const automation = `<section class="card padded assist-hub-card" data-assist-hub-automation>
    <div class="assist-row assist-hub-heading"><h2>${e(t('自律自動返信・自動転送'))}</h2><div class="assist-hub-heading-actions">${badge}${stopButton}</div></div>
    <p>${e(t('現在のモード'))}: <strong data-assist-hub-mode>${e(displayMode)}</strong></p>
    ${stageList}${effect}${inactive}${warning}${form}
    <p class="form-error" role="alert" data-assist-hub-error hidden></p>
    <dl class="props">
      <dt>${e(t('自動一次返信'))}</dt><dd><span data-assist-hub-reply>${e(replyValue)}</span> <a href="#assist?view=reply">${e(t('設定'))}</a></dd>
      <dt>${e(t('自動転送'))}</dt><dd><span data-assist-hub-routing>${e(routingValue)}</span> <a href="#assist?view=transfer">${e(t('設定'))}</a></dd>
      <dt>${e(t('規程による自動一次返信'))}</dt><dd data-assist-hub-policy-reply>${e(policyValue)}</dd>
      <dt>${e(t('24時間の外部 API 予約枠'))}</dt><dd data-assist-hub-quota>${e(Number(monitor.reserved ?? 0))} / 20</dd>
    </dl>
    <p><a href="#policies">${e(t('社内規程'))}</a></p>
  </section>`;
  return top + automation + checklist + copilotCard();
}

export async function render() {
  const { signal } = state;
  const role = state.user?.role;
  if (!['agent', 'admin'].includes(role) || state.user?.approval_only) {
    const error = new Error(t('権限がありません。'));
    error.status = 403;
    throw error;
  }
  try {
    const status = await api('governance/status', { signal });
    if (signal.aborted) return null;
    state.auditor = status?.auditor ?? null;
    state.auditorLoaded = Boolean(status?.auditor);
  } catch (error) {
    if (signal.aborted || error?.name === 'AbortError') return null;
    if (error.status === 401) throw error;
    state.auditor = null;
    state.auditorLoaded = false;
    refreshChrome('assist');
    const denied = new Error(t('権限がありません。'));
    denied.status = 403;
    throw denied;
  }
  if (state.auditor?.granted !== false) {
    refreshChrome('assist');
    const error = new Error(t('権限がありません。'));
    error.status = 403;
    throw error;
  }
  closeDetail(false);
  let params = state.params;
  if (params.get('tab') === 'gaps') {
    const next = rewriteTabGaps(params);
    history.replaceState(null, '', '#assist?' + next);
    state.params = next;
    params = next;
  }
  const view = params.get('view') || 'home';
  const scope = params.get('scope') || '';
  const companyIntake = Boolean(state.user?.company && state.user?.incident_intake);
  const admin = role === 'admin';
  const tabs = assistTabs({ view, scope, role, companyIntake });
  if (companyIntake && ['reply', 'transfer', 'external', 'shadow', 'improvement', 'monitor', 'quality'].includes(view)) {
    return companyDisabled(tabs);
  }
  if (!admin) {
    if (view === 'home') return renderHome(tabs, role, companyIntake);
    if (view === 'gaps') {
      const gaps = await import('../views/assist-gaps.js');
      if (signal.aborted) return null;
      return gaps.render(tabs);
    }
    if (view === 'report') {
      const report = await import('../views/assist-report.js');
      if (signal.aborted) return null;
      return report.render(tabs);
    }
    if (['reply', 'transfer', 'external', 'shadow', 'improvement', 'monitor', 'quality'].includes(view)) {
      const error = new Error(t('権限がありません。'));
      error.status = 403;
      throw error;
    }
    return renderHome(tabs, role, companyIntake);
  }
  if (view === 'home') return renderHome(tabs, role, companyIntake);
  if (view === 'reply') {
    const { autoReplyPanel } = await import('../views/auto-reply.js');
    if (signal.aborted) return null;
    const c = pageCopy[lang()];
    return header(c.replyTitle, c.replyIntro) + tabs +
      `<p class="muted" data-assist-reply-policies>${e(c.replyGuide)} <a href="#policies">${e(c.replyGuideLink)}</a>${e(c.replyGuideSuffix)}</p>` +
      autoReplyPanel(true);
  }
  if (view === 'transfer') {
    const { escalationPanel } = await import('../views/escalation.js');
    if (signal.aborted) return null;
    const c = pageCopy[lang()];
    return header(c.transferTitle, c.transferIntro) + tabs + escalationPanel(true);
  }
  if (view === 'external') {
    const external = await import('../views/assist-external.js');
    if (signal.aborted) return null;
    const c = external.externalCopy();
    return header(c.pageTitle, c.pageIntro) + tabs + external.externalPanel();
  }
  if (view === 'shadow') {
    const shadow = await import('../views/assist-shadow.js');
    if (signal.aborted) return null;
    return shadow.render(tabs);
  }
  if (view === 'improvement') {
    const improvement = await import('../views/assist-improvement.js');
    if (signal.aborted) return null;
    return improvement.render(tabs);
  }
  if (view === 'monitor') {
    const monitor = scope === 'effect' ? await import('../views/assist-reply-effect.js')
      : scope === 'normal' ? await import('../views/assist-reply-review.js')
      : await import('../views/assist-monitor.js');
    if (signal.aborted) return null;
    return monitor.render(tabs);
  }
  if (view === 'gaps') {
    const gaps = await import('../views/assist-gaps.js');
    if (signal.aborted) return null;
    return gaps.render(tabs);
  }
  if (view === 'report') {
    const report = await import('../views/assist-report.js');
    if (signal.aborted) return null;
    return report.render(tabs);
  }
  if (view === 'quality') {
    const quality = await import('../views/assist-quality.js');
    if (signal.aborted) return null;
    return quality.render(tabs);
  }
  return renderHome(tabs, role, companyIntake);
}

export function submitForm(form, values) {
  if (form.id === 'assist-hub-mode') {
    const mode = String(values.mode ?? '');
    if (!mode) return true;
    if (!form.isConnected) return true;
    const current = form.dataset.currentMode ?? '';
    const names = [];
    if (form.dataset.reply === '1') names.push(t('自動一次返信'));
    if (form.dataset.routing === '1') names.push(t('自動転送'));
    if (form.dataset.policy === '1') names.push(t('規程による自動一次返信'));
    if (mode === 'normal') {
      let message = `${t('全対象に戻すと、設定に従って新規チケットに自動で返信・転送します。続けますか？')}\n${t('有効になる機能')}: ${names.length ? names.join(' / ') : t('なし')}`;
      if (current === 'limited') message += `\n${t('限定運用の承認は解除されます。')}`;
      if (!confirm(message)) return true;
    } else if (current === 'limited') {
      if (!confirm(t('限定運用の承認は解除されます。続けますか？'))) return true;
    }
    void submit(form, 'assist/mode', 'PUT', { version: Number(values.version), mode }, () => update(t('モードを変更しました。')));
    return true;
  }
  if (form.classList.contains('reply-evaluation')) {
    void import('../views/assist-reply-effect.js').then(view => view.record(form, values));
    return true;
  }
  if (form.classList.contains('reply-review')) {
    void import('../views/assist-reply-review.js').then(view => view.record(form, values));
    return true;
  }
  if (form.classList.contains('assist-monitor')) {
    void import('../views/assist-monitor.js').then(view => view.review(form, values));
    return true;
  }
  if (form.classList.contains('assist-scope')) {
    void import('../views/assist-improvement.js').then(view => view.changeScope(form, values));
    return true;
  }
  if (form.id === 'assist-report-filters') {
    if (values.last30) {
      setHash('#assist?view=report' + (values.source === 'policy' ? '&source=policy' : ''));
      return true;
    }
    const search = new URLSearchParams({ view: 'report' });
    for (const key of ['from', 'to', 'kind', 'provider', 'source']) if (values[key]) search.set(key, values[key]);
    setHash('#assist?' + search);
    return true;
  }
  return false;
}

export async function action(name, button) {
  if (name === 'assist-hub-observe') {
    const form = document.getElementById('assist-hub-mode');
    if (form?.elements?.mode) {
      form.elements.mode.value = 'shadow';
      form.elements.mode.dispatchEvent(new Event('change', { bubbles: true }));
      form.requestSubmit();
    }
    return true;
  }
  if (name === 'assist-hub-stop') {
    if (!confirm(t('緊急停止します。自動の返信・振り分けと、担当者の操作を含む外部AIへの送信をすべて止めます。よろしいですか？'))) return true;
    const card = button.closest('[data-assist-hub-automation]');
    const error = card?.querySelector('[data-assist-hub-error]');
    if (error) { error.hidden = true; error.textContent = ''; }
    button.disabled = true;
    const showError = (err) => {
      if (!error) return;
      error.textContent = err?.status === 409
        ? t('他の操作でモードが変更されました。最新の状態を確認してください。')
        : errorMessage(err);
      error.hidden = false;
      error.focus?.();
    };
    const stopMode = (version) => api('assist/mode', {
      method: 'PUT', payload: { version: Number(version), mode: 'paused' },
      operation: crypto.randomUUID(), signal: state.signal,
    });
    try {
      try {
        await stopMode(button.dataset.version);
      } catch (err) {
        if (state.signal.aborted) return true;
        if (err.status === 401) { await sessionExpired(); return true; }
        if (err.status !== 409) { showError(err); return true; }
        const latest = await api('assist/mode', { signal: state.signal });
        if (state.signal.aborted) return true;
        if (latest?.mode === 'paused') {
          await update(t('緊急停止しました。'));
          return true;
        }
        try {
          await stopMode(latest.version);
        } catch (retryErr) {
          if (state.signal.aborted) return true;
          if (retryErr.status === 401) { await sessionExpired(); return true; }
          showError(retryErr);
          return true;
        }
      }
      await update(t('緊急停止しました。'));
    } catch (err) {
      if (state.signal.aborted) return true;
      if (err.status === 401) { await sessionExpired(); return true; }
      showError(err);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
    return true;
  }
  if (name === 'gap-preview') {
    const view = await import('../views/assist-gaps.js');
    await view.previewGap(button);
    return true;
  }
  if (name === 'shadow-refresh' || name === 'assist-hub-refresh') {
    await update('');
    return true;
  }
  return false;
}

export async function mount() {
  localizeOperations(document.querySelector('#main'));
  localizeOperations(document.querySelector('#item-detail'));
  const view = state.params.get('view') || 'home';
  if (state.user?.role === 'admin' && !(state.user?.company && state.user?.incident_intake)
    && (view === 'reply' || view === 'transfer')) {
    const { mountPolicies } = await import('../views/assist-policies.js');
    if (!state.signal.aborted) mountPolicies(view);
  }
  if (state.user?.role === 'admin' && !(state.user?.company && state.user?.incident_intake)
    && view === 'external') {
    const { mountExternal } = await import('../views/assist-external.js');
    if (!state.signal.aborted) mountExternal();
  }
}

export const assistHubRoute = Object.freeze({
  hashes: ['#assist', '#assist?view=reply', '#assist?view=transfer', '#assist?view=external', '#assist?view=shadow',
    '#assist?view=improvement', '#assist?view=monitor', '#assist?view=gaps', '#assist?view=report',
    '#assist?view=quality', '#assist?tab=gaps'],
});
