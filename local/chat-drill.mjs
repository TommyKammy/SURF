// Slack / Teams drill: runs the whole chat flow against a SURF over HTTP,
// without a browser, and the same flow through the screen's API beside it.
//
//   npm run chat:drill            # a fresh in-memory SURF, both sources
//
// Per source it sends signed mock events for: a question that gets article
// suggestions, "create ticket", the agent's public reply arriving in the
// requester's thread (and the internal note and assignment not arriving), the
// requester's reply in that thread, resolution, and a two-step approval
// decided from the approvers' notices. The ticket and request it produced are
// then compared with the ones the screen's API produced.
import { randomUUID } from 'node:crypto';
import { chatButton, chatMessage, postChatEvent } from './chat-signature.mjs';

const personas = ['requester', 'agent', 'platform-agent', 'manager', 'service-owner', 'admin'];

function client(origin) {
  const cookies = {};
  async function call(persona, path, { method, body } = {}) {
    const verb = method ?? (body === undefined ? 'GET' : 'POST');
    const headers = { origin };
    if (cookies[persona]) headers.cookie = cookies[persona];
    if (verb !== 'GET') headers['idempotency-key'] = randomUUID();
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`${origin}/api/v1/${path}`, {
      method: verb, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const value = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`${verb} ${path} as ${persona}: ${response.status} ${JSON.stringify(value)}`);
    return value;
  }
  async function signIn() {
    for (const persona of personas) {
      const response = await fetch(`${origin}/api/v1/local/login`, {
        method: 'POST', headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ persona }),
      });
      if (!response.ok) throw new Error(`sign-in ${persona}: ${response.status}`);
      cookies[persona] = response.headers.get('set-cookie').split(';')[0];
    }
  }
  return { call, signIn };
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

/** What a person sees of a ticket, without IDs, numbers or times. */
function ticketView(detail) {
  return {
    status: detail.ticket.status,
    category: detail.ticket.category,
    replies: (detail.replies ?? []).map((reply) => ({
      author: reply.author, visibility: reply.visibility, body: reply.body,
    })),
  };
}

function requestView(detail) {
  return {
    state: detail.request.state,
    workflowState: detail.request.workflow_state,
    fulfilled: Boolean(detail.request.ticket),
    history: (detail.history ?? []).map((entry) => ({
      step: entry.step_key ?? entry.step, decision: entry.decision, actor: entry.actor_id ?? entry.actor,
    })).sort((a, b) => `${a.step}${a.decision}`.localeCompare(`${b.step}${b.decision}`)),
  };
}

export async function publishDrillItem(call, itemId) {
  const draft = await call('admin', 'catalog-designer', {
    body: {
      itemId, title: 'チャット承認の確認', summary: 'Slack・Teams からの2段階承認を確認します。',
      category: 'other', fulfillmentGroupId: 'helpdesk',
      fields: [
        { key: 'note', label: '内容', type: 'text', required: true, maxLength: 120 },
        { key: 'reason', label: '申請理由', type: 'textarea', required: true, maxLength: 600, approvalOnly: true },
      ],
      workflow: {
        schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'multi',
        steps: [
          { key: 'manager', title: '上長', kind: 'manager' },
          { key: 'owner', title: 'サービス責任者', kind: 'fixed', approver_id: 'service-owner' },
        ],
      },
    },
  });
  await call('admin', `catalog-designer/${itemId}/publish`, {
    body: { draftVersion: draft.draft.version, expectedRevision: 0 },
  });
}

export async function runChatDrill({ origin, secret, sources = ['slack', 'teams'], log = () => {} }) {
  const { call, signIn } = client(origin);
  await signIn();
  // Service IDs are lowercase letters and hyphens only.
  const itemId = `chat-drill-${[...randomUUID().replace(/[^a-f]/g, '')].slice(0, 8).join('') || 'item'}`;
  await publishDrillItem(call, itemId);
  const report = {};
  for (const source of sources) report[source] = await scenario({ call, origin, secret, source, itemId, log });
  return report;
}

async function scenario({ call, origin, secret, source, itemId, log }) {
  const address = (persona) => `@${persona}.${source}.mock`;
  const eventId = () => `${source}-${randomUUID()}`;
  const send = async (event) => {
    const result = await postChatEvent(origin, secret, source, event);
    check(result.status < 300, `${source} event: ${result.status} ${JSON.stringify(result.body)}`);
    return result.body;
  };
  const process = () => call('admin', 'deliveries/process', { body: { limit: 100 } });
  const thread = async (persona, match) => {
    const { threads } = await call('admin', `integrations/chat/threads?source=${source}&user=${persona}`);
    return threads.find(match) ?? null;
  };
  const steps = [];
  const step = (name, detail = '') => {
    steps.push(detail ? `${name}: ${detail}` : name);
    log(`[${source}] ${name}${detail ? ` — ${detail}` : ''}`);
  };

  // Teams notices are off by default; the people in the drill turn them on.
  if (source === 'teams') {
    for (const persona of ['requester', 'agent', 'platform-agent', 'manager', 'service-owner']) {
      await call(persona, 'notification-preferences', {
        method: 'PATCH',
        body: { preferences: ['public_reply', 'status_change', 'approval_request'].map((kind) => ({ kind, teams: true })) },
      });
    }
  }
  await process();

  // (a) A question, three article suggestions at most, then "create ticket".
  const text = 'VPNに接続できません\n今朝から社外で VPN の認証エラーが続いています。';
  const root = eventId();
  const asked = await send(chatMessage(source, { id: root, user: address('requester'), text }));
  check(asked.status === 'suggested', `expected suggestions, got ${asked.status}`);
  const suggestion = asked.replies[0];
  check(suggestion.articles.length >= 1 && suggestion.articles.length <= 3, 'one to three articles are suggested');
  step('質問 → 記事候補', suggestion.articles.map((article) => article.title).join(' / '));
  const create = suggestion.actions.find((entry) => entry.id === 'create_ticket');
  const press = chatButton(source, {
    id: eventId(), user: address('requester'), action: 'create_ticket', ref: create.value, thread: root,
  });
  const created = await send(press);
  check(created.status === 'ticket_created', `expected a ticket, got ${created.status}`);
  const resent = await send(press);
  check(resent.replay === true && resent.ticket.id === created.ticket.id, 'a resent press replays the same ticket');
  step('起票する', `${created.ticket.label}（再送は同じチケット）`);
  const chatTicket = created.ticket.id;
  const screenTicket = (await call('requester', 'tickets', {
    body: { title: 'VPNに接続できません', description: text, category: 'network', impact: 2, urgency: 2 },
  })).targetId;

  // (b) The agent of the group the ticket was routed to works both tickets on
  // the screen: assignment, an internal note and a public reply. Only the
  // public reply reaches the requester.
  const routed = (await call('admin', `tickets/${chatTicket}`)).ticket.group_id;
  const agent = routed === 'platform' ? 'platform-agent' : 'agent';
  for (const id of [chatTicket, screenTicket]) {
    const { ticket } = await call(agent, `tickets/${id}`);
    await call(agent, `tickets/${id}`, {
      method: 'PATCH',
      body: {
        version: ticket.version, status: ticket.status, category: ticket.category, impact: ticket.impact,
        urgency: ticket.urgency, groupId: ticket.group_id, assigneeId: agent, tags: ticket.tags ?? '',
      },
    });
    await call(agent, `tickets/${id}/replies`, { body: { body: '内部メモ: 認証基盤の障害と関連を確認中', visibility: 'private' } });
    await call(agent, `tickets/${id}/replies`, { body: { body: 'VPN クライアントを再起動してお試しください。', visibility: 'public' } });
  }
  await process();
  const requesterThread = await thread('requester', (entry) => entry.threadKey === root);
  check(requesterThread, 'the requester has the intake thread');
  const delivered = requesterThread.entries.filter((entry) => entry.direction === 'out');
  check(delivered.some((entry) => entry.text.includes('VPN クライアントを再起動してお試しください。')),
    'the public reply is delivered into the requester thread');
  check(!delivered.some((entry) => entry.text.includes('内部メモ')), 'the internal note never reaches the requester thread');
  check(!delivered.some((entry) => entry.text.includes('担当')), 'assignment changes never reach the requester thread');
  step('担当者の公開返信 → 依頼者のスレッド', `${delivered.length} 件（内部メモ・担当変更は配送なし）`);

  // The requester answers inside the thread; it becomes a public reply.
  const answer = '再起動したら接続できました。ありがとうございます。';
  const replied = await send(chatMessage(source, { id: eventId(), user: address('requester'), text: answer, thread: root }));
  check(replied.status === 'reply_created', `expected a reply, got ${replied.status}`);
  await call('requester', `tickets/${screenTicket}/replies`, { body: { body: answer, visibility: 'public' } });
  step('依頼者のスレッド返信 → 公開返信');

  for (const id of [chatTicket, screenTicket]) {
    const { ticket } = await call(agent, `tickets/${id}`);
    await call(agent, `tickets/${id}`, {
      method: 'PATCH',
      body: {
        version: ticket.version, status: 'resolved', category: ticket.category, impact: ticket.impact,
        urgency: ticket.urgency, groupId: ticket.group_id, assigneeId: ticket.assignee_id, tags: ticket.tags ?? '',
      },
    });
  }
  await process();
  const resolvedThread = await thread('requester', (entry) => entry.threadKey === root);
  check(resolvedThread.entries.some((entry) => entry.direction === 'out' && entry.text.includes('resolved')),
    'the resolution is delivered into the requester thread');
  const ticketMatch = JSON.stringify(ticketView(await call('requester', `tickets/${chatTicket}`)))
    === JSON.stringify(ticketView(await call('requester', `tickets/${screenTicket}`)))
    && JSON.stringify(ticketView(await call(agent, `tickets/${chatTicket}`)))
    === JSON.stringify(ticketView(await call(agent, `tickets/${screenTicket}`)));
  check(ticketMatch, 'the chat ticket matches the screen ticket');
  step('解決', '画面からの操作と一致');

  // (c) Two-step approval decided from the notices' buttons.
  const submit = async () => (await call('requester', 'requests', {
    body: { itemId, revision: 1, answers: { note: `${source} の確認`, reason: 'チャット承認の試験' } },
  })).targetId;
  const chatRequest = await submit();
  const screenRequest = await submit();
  for (const [persona, stepName] of [['manager', '上長'], ['service-owner', 'サービス責任者']]) {
    await process();
    const notice = await thread(persona, (entry) => entry.target?.id === chatRequest);
    const button = notice?.entries.findLast((entry) => entry.direction === 'out' && entry.actions?.length);
    check(button, `${persona} has an approval notice with buttons`);
    const decided = await send(chatButton(source, {
      id: eventId(), user: address(persona), action: 'approve', ref: button.messageId, thread: notice.threadKey,
    }));
    check(decided.status === 'decision_recorded', `expected a decision, got ${decided.status} ${decided.reason ?? ''}`);
    const { request } = await call(persona, `requests/${screenRequest}`);
    await call(persona, `requests/${screenRequest}/decision`, {
      body: { version: request.version, decision: 'approve', reason: '' },
    });
    step(`承認（${stepName}）`, decided.request.state);
  }
  const requestMatch = JSON.stringify(requestView(await call('requester', `requests/${chatRequest}`)))
    === JSON.stringify(requestView(await call('requester', `requests/${screenRequest}`)));
  check(requestMatch, 'the chat request matches the screen request');
  step('2段階承認', '画面からの操作と一致');
  return { steps, agent, chatTicket, screenTicket, chatRequest, screenRequest, intakeThread: root };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { start } = await import('./runtime.mjs');
  const secret = randomUUID();
  const app = await start({ chatSigningSecret: secret });
  try {
    await runChatDrill({ origin: app.url.origin, secret, log: (line) => console.log(line) });
    console.log('Slack・Teams の通しの確認が完了しました。');
  } finally {
    await app.mf.dispose();
  }
}
