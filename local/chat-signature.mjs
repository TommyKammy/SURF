// Signs a local mock Slack / Teams event the way src/integrations/chat.ts
// verifies it: HMAC-SHA256 over "v0:<unix seconds>:<raw body>" with a key
// derived per source from the local secret. Used by local/chat-mock.mjs and
// the tests; nothing here talks to a real chat service.
import { createHmac } from 'node:crypto';

export const chatSignatureHeaders = {
  slack: { signature: 'x-slack-signature', timestamp: 'x-slack-request-timestamp' },
  teams: { signature: 'x-teams-signature', timestamp: 'x-teams-request-timestamp' },
};

export function chatSigningKey(secret, source) {
  return createHmac('sha256', secret).update(`surf-chat:${source}`).digest();
}

export function signChatEvent(secret, source, raw, timestamp = Math.floor(Date.now() / 1000)) {
  const signature = createHmac('sha256', chatSigningKey(secret, source))
    .update(`v0:${timestamp}:${raw}`).digest('hex');
  const names = chatSignatureHeaders[source];
  return { [names.timestamp]: String(timestamp), [names.signature]: `v0=${signature}` };
}

/** Posts one signed event to a running SURF and returns { status, body }. */
export async function postChatEvent(origin, secret, source, event, { timestamp, signature } = {}) {
  const raw = JSON.stringify(event);
  const headers = { 'content-type': 'application/json', ...signChatEvent(secret, source, raw, timestamp) };
  if (signature !== undefined) headers[chatSignatureHeaders[source].signature] = signature;
  const response = await fetch(`${origin}/api/v1/integrations/${source}/events`, {
    method: 'POST', headers, body: raw,
  });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { text };
  }
  return { status: response.status, body };
}

/** Builds the source's event shape for a message or a button press. */
export function chatMessage(source, { id, user, text, thread }) {
  if (source === 'slack') {
    return {
      type: 'event_callback', event_id: id,
      event: { type: 'message', user, text, ts: id, ...(thread ? { thread_ts: thread } : {}) },
    };
  }
  return { type: 'message', id, from: { id: user }, text, ...(thread ? { replyToId: thread } : {}) };
}

export function chatButton(source, { id, user, action, ref, reason, thread }) {
  if (source === 'slack') {
    return {
      type: 'block_actions', event_id: id, user: { id: user },
      ...(thread ? { container: { thread_ts: thread } } : {}),
      actions: [{ action_id: action, value: ref, ...(reason ? { reason } : {}) }],
    };
  }
  return {
    type: 'invoke', name: 'adaptiveCard/action', id, from: { id: user },
    ...(thread ? { replyToId: thread } : {}),
    value: { action: { type: 'Action.Execute', verb: action, data: { ref, ...(reason ? { reason } : {}) } } },
  };
}
