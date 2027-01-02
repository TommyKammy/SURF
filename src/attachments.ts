/**
 * Stage 3: local-only attachments.
 *
 * The HTTP router is intentionally not imported here. The integration contract
 * for Env, routes, and the browser shell lives in
 * /tmp/surf-plan.931Fom/attachment-integration.md.
 *
 * Safety model:
 * - uploads are written to a quarantine prefix first;
 * - a local synthetic inspection adapter runs on the exact in-memory bytes;
 * - only those inspected bytes are promoted to the approved prefix with an R2
 *   SHA-256 check;
 * - downloads re-check the current session, target visibility, attachment
 *   visibility, status, and the stored hash on every request;
 * - signed URLs are short-lived and bound to the current session.
 */
import { conflict, forbidden, HttpError, invalid, json, missing, uuid } from './http.js';
import { recordExport } from './export-audit.js';
import { requestAccessSql } from './request-access.js';
import { FILE_RESERVED, reserveFile, settleFile } from './retention-delete.js';
import {
  activeActor, commit, committed, rows, staffTicket, statement, visibleTicket,
  type Context, type Value,
} from './store.js';

export type AttachmentTargetType = 'ticket' | 'request';
export type AttachmentVisibility = 'public' | 'private';
export type AttachmentStatus = 'pending' | 'approved' | 'rejected';

export const ATTACHMENT_MAX_BYTES = 8 * 1024 * 1024;
export const ATTACHMENT_MAX_PER_TARGET = 20;
export const ATTACHMENT_MAX_TOTAL_BYTES = 40 * 1024 * 1024;
export const ATTACHMENT_SIGNED_URL_TTL_SECONDS = 60;
export const ATTACHMENT_QUARANTINE_PREFIX = 'quarantine/';
export const ATTACHMENT_APPROVED_PREFIX = 'approved/';

const typeRules: Record<string, readonly string[]> = {
  'text/plain': ['.txt', '.log', '.md'],
  'text/csv': ['.csv'],
  'application/pdf': ['.pdf'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
};

export const ATTACHMENT_POLICY = Object.freeze({
  maxBytes: ATTACHMENT_MAX_BYTES,
  maxPerTarget: ATTACHMENT_MAX_PER_TARGET,
  maxTotalBytes: ATTACHMENT_MAX_TOTAL_BYTES,
  signedUrlTtlSeconds: ATTACHMENT_SIGNED_URL_TTL_SECONDS,
  allowedTypes: typeRules,
});

export interface AttachmentEnv {
  ATTACHMENTS: R2Bucket;
  ATTACHMENT_SIGNING_KEY: string;
}

export interface AttachmentOptions {
  inspector?: AttachmentInspector;
  /** Test seam for expiry. Milliseconds since epoch. */
  now?: number;
  /** Short-lived link lifetime, clamped to 5..300 seconds. */
  ttlSeconds?: number;
}

export interface AttachmentInspectionInput {
  filename: string;
  content_type: string;
  byte_size: number;
  sha256: string;
  bytes: Uint8Array;
}

export type AttachmentInspectionResult =
  | { outcome: 'clean'; reason?: string }
  | { outcome: 'rejected'; reason: string }
  | { outcome: 'unavailable'; reason?: string };

export interface AttachmentInspector {
  name: string;
  inspect(input: AttachmentInspectionInput): Promise<AttachmentInspectionResult>;
}

interface AttachmentRow {
  id: string;
  target_type: AttachmentTargetType;
  target_id: string;
  uploader_id: string;
  uploader: string;
  filename: string;
  content_type: string;
  byte_size: number;
  sha256: string;
  visibility: AttachmentVisibility;
  status: AttachmentStatus;
  hold_reason: string | null;
  rejection_reason: string | null;
  staging_key: string;
  object_key: string | null;
  inspected_sha256: string | null;
  inspected_size: number | null;
  inspected_type: string | null;
  scanner: string | null;
  inspection_attempts: number;
  created_at: string;
  inspected_at: string | null;
  promoted_at: string | null;
  version: number;
}

interface TargetRow {
  target_id: string;
  requester_id: string;
  can_manage: number;
}

interface TokenPayload {
  v: 1;
  a: string;
  t: AttachmentTargetType;
  i: string;
  u: string;
  s: string;
  e: number;
  issueEventId: string;
}

const signingKeys = new Map<string, Promise<CryptoKey>>();

const liveSession = `EXISTS (SELECT 1 FROM local_sessions s
  JOIN users session_user ON session_user.id = s.user_id AND session_user.active = 1
  WHERE s.token = ? AND s.user_id = u.id AND s.expires_at > unixepoch())`;

// Legacy requests keep manager_id/owner_id/catalog_owners; extended Draflow
// requests use their pinned route, effective approver, active delegation and
// decision history through the same predicate as requestRead.
const { manage: requestManage, visible: visibleRequest } = requestAccessSql();

function targetQuery(type: AttachmentTargetType) {
  if (type === 'ticket') {
    return `SELECT t.id AS target_id, t.requester_id, (${staffTicket}) AS can_manage
      FROM tickets t JOIN users u ON ${activeActor}
      WHERE t.id = ? AND ${liveSession} AND ${visibleTicket}`;
  }
  return `SELECT r.id AS target_id, r.requester_id, (${requestManage}) AS can_manage
    FROM catalog_requests r JOIN users u ON ${activeActor}
    WHERE r.id = ? AND ${liveSession} AND ${visibleRequest}`;
}

async function resolveTarget(ctx: Context, type: AttachmentTargetType, id: string) {
  if (!uuid.test(id)) return missing();
  const target = await statement(ctx, targetQuery(type), ctx.actor.id, id, ctx.session)
    .first<TargetRow>();
  if (!target) return missing();
  if (ctx.company?.approvers.includes(ctx.actor.id)) target.can_manage = 0;
  return target;
}

// Each attempt writes an object of its own. Cleaning up one attempt can then
// never remove the bytes another attempt recorded.
function attemptKey(prefix: string, type: AttachmentTargetType, targetId: string, attachmentId: string) {
  return `${prefix}${type}/${targetId}/${attachmentId}/${crypto.randomUUID()}`;
}

function policyView() {
  return {
    max_bytes: ATTACHMENT_MAX_BYTES,
    max_per_target: ATTACHMENT_MAX_PER_TARGET,
    max_total_bytes: ATTACHMENT_MAX_TOTAL_BYTES,
    signed_url_ttl_seconds: ATTACHMENT_SIGNED_URL_TTL_SECONDS,
    allowed_types: Object.entries(typeRules).map(([content_type, extensions]) => ({
      content_type,
      extensions: [...extensions],
    })),
  };
}

function publicAttachment(row: AttachmentRow) {
  return {
    id: row.id,
    target_type: row.target_type,
    target_id: row.target_id,
    uploader_id: row.uploader_id,
    uploader: row.uploader,
    filename: row.filename,
    content_type: row.content_type,
    byte_size: row.byte_size,
    sha256: row.sha256,
    visibility: row.visibility,
    status: row.status,
    hold_reason: row.hold_reason,
    rejection_reason: row.rejection_reason,
    scanner: row.scanner,
    inspection_attempts: row.inspection_attempts,
    created_at: row.created_at,
    inspected_at: row.inspected_at,
    promoted_at: row.promoted_at,
    version: row.version,
    can_download: row.status === 'approved',
  };
}

function attachmentSelect() {
  return `a.id, a.target_type, a.target_id, a.uploader_id, uploader.name AS uploader,
    a.filename, a.content_type, a.byte_size, a.sha256, a.visibility, a.status,
    a.hold_reason, a.rejection_reason, a.staging_key, a.object_key,
    a.inspected_sha256, a.inspected_size, a.inspected_type, a.scanner,
    a.inspection_attempts, a.created_at, a.inspected_at, a.promoted_at, a.version
    FROM attachments a JOIN users uploader ON uploader.id = a.uploader_id`;
}

async function attachmentById(
  ctx: Context, type: AttachmentTargetType, targetId: string, attachmentId: string,
) {
  return statement(ctx, `SELECT ${attachmentSelect()}
    WHERE a.id = ? AND a.target_type = ? AND a.target_id = ?`,
  attachmentId, type, targetId).first<AttachmentRow>();
}

export async function sha256Hex(bytes: Uint8Array) {
  // Copy into an ArrayBuffer-backed view so the DOM CryptoBuffer type is
  // independent of the caller's view type.
  const copy = new Uint8Array(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function operationFingerprint(action: string, input: unknown[]) {
  return sha256Hex(new TextEncoder().encode(JSON.stringify([action, input])));
}

function cleanReason(value: unknown, fallback: string) {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
  return (text || fallback).slice(0, 200);
}

/**
 * The local adapter is deliberately synthetic. It checks magic bytes and a few
 * obvious malicious markers, but it is not an antivirus engine. A missing
 * adapter, a thrown error, or an explicit "unavailable" result leaves the file
 * in quarantine so that the normal reply path stays usable.
 */
export const syntheticAttachmentInspector: AttachmentInspector = {
  name: 'surf-local-synthetic-v1',
  async inspect(input) {
    const bytes = input.bytes;
    if (bytes.byteLength === 0) return { outcome: 'rejected', reason: 'empty_file' };
    if (bytes.byteLength > ATTACHMENT_MAX_BYTES) return { outcome: 'rejected', reason: 'too_large' };

    if (input.content_type === 'text/plain' || input.content_type === 'text/csv') {
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        return { outcome: 'rejected', reason: 'invalid_utf8' };
      }
      if (text.includes('\0')) return { outcome: 'rejected', reason: 'binary_text' };
      if (/EICAR-STANDARD-ANTIVIRUS-TEST-FILE|SURF-SYNTHETIC-MALWARE/i.test(text)) {
        return { outcome: 'rejected', reason: 'malware_signature' };
      }
      return { outcome: 'clean' };
    }

    if (input.content_type === 'application/pdf') {
      const head = new TextDecoder('latin1').decode(bytes.subarray(0, 5));
      if (head !== '%PDF-') return { outcome: 'rejected', reason: 'signature_mismatch' };
      const body = new TextDecoder('latin1').decode(bytes);
      if (/\/JavaScript\b|\/JS\b|\/OpenAction\b/.test(body)) {
        return { outcome: 'rejected', reason: 'active_pdf_content' };
      }
      return { outcome: 'clean' };
    }

    if (input.content_type === 'image/png') {
      const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
      if (bytes.byteLength < signature.length ||
        signature.some((value, index) => bytes[index] !== value)) {
        return { outcome: 'rejected', reason: 'signature_mismatch' };
      }
      return { outcome: 'clean' };
    }

    if (input.content_type === 'image/jpeg') {
      if (bytes.byteLength < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
        return { outcome: 'rejected', reason: 'signature_mismatch' };
      }
      return { outcome: 'clean' };
    }

    return { outcome: 'rejected', reason: 'unsupported_type' };
  },
};

function readBodyLimit(request: Request) {
  const declared = request.headers.get('content-length');
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isFinite(length) || length < 0) return invalid('ファイルサイズを確認できません。');
    if (length > ATTACHMENT_MAX_BYTES) {
      throw new HttpError(413, 'ATTACHMENT_TOO_LARGE',
        `ファイルは ${Math.floor(ATTACHMENT_MAX_BYTES / 1024 / 1024)} MiB 以下にしてください。`);
    }
  }
}

async function readBody(request: Request) {
  readBodyLimit(request);
  const reader = request.body?.getReader();
  if (!reader) return invalid('ファイル本体がありません。');
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > ATTACHMENT_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        throw new HttpError(413, 'ATTACHMENT_TOO_LARGE',
          `ファイルは ${Math.floor(ATTACHMENT_MAX_BYTES / 1024 / 1024)} MiB 以下にしてください。`);
      }
      chunks.push(value.slice());
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) return invalid('空のファイルは添付できません。');
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function uploadMetadata(request: Request) {
  const url = new URL(request.url);
  const rawName = url.searchParams.get('filename');
  if (rawName === null) return invalid('ファイル名を指定してください。');
  const filename = rawName.trim().normalize('NFC');
  if (filename.length < 1 || filename.length > 120 ||
    /[\/\\\u0000-\u001f\u007f]/.test(filename)) {
    return invalid('ファイル名は1〜120文字で、パスや制御文字を含めないでください。');
  }
  const visibility = url.searchParams.get('visibility') ?? 'public';
  if (visibility !== 'public' && visibility !== 'private') {
    return invalid('公開範囲を確認してください。');
  }
  let contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
  if (contentType === 'image/jpg') contentType = 'image/jpeg';
  const extensions = typeRules[contentType];
  if (!extensions) {
    throw new HttpError(415, 'ATTACHMENT_TYPE_UNSUPPORTED',
      '添付できる形式はテキスト、CSV、PDF、PNG、JPEG です。');
  }
  const dot = filename.lastIndexOf('.');
  const extension = dot >= 0 ? filename.slice(dot).toLowerCase() : '';
  if (!extensions.includes(extension)) {
    throw new HttpError(415, 'ATTACHMENT_TYPE_UNSUPPORTED',
      `この形式の拡張子は添付できません（${extensions.join(', ')}）。`);
  }
  return { filename, contentType, visibility: visibility as AttachmentVisibility };
}

function uploadGate(type: AttachmentTargetType) {
  const target = type === 'ticket'
    ? `tickets t JOIN users u ON ${activeActor} WHERE t.id = ? AND ${visibleTicket}
       AND (? = 'public' OR ${staffTicket})`
    : `catalog_requests r JOIN users u ON ${activeActor} WHERE r.id = ? AND ${visibleRequest}
       AND (? = 'public' OR ${requestManage})`;
  return `SELECT 1 FROM ${target}
    AND (SELECT count(*) FROM attachments a WHERE a.target_type = '${type}'
      AND a.target_id = ${type === 'ticket' ? 't.id' : 'r.id'} AND a.status != 'rejected') < ?
    AND (SELECT coalesce(sum(a.byte_size), 0) FROM attachments a
      WHERE a.target_type = '${type}' AND a.target_id = ${type === 'ticket' ? 't.id' : 'r.id'}
        AND a.status != 'rejected') + ? <= ?`;
}

function uploadGateArgs(
  ctx: Context, targetId: string, visibility: AttachmentVisibility, byteSize: number,
): Value[] {
  return [
    ctx.actor.id, targetId, visibility,
    ATTACHMENT_MAX_PER_TARGET, byteSize, ATTACHMENT_MAX_TOTAL_BYTES,
  ];
}

function inspectGate(type: AttachmentTargetType) {
  if (type === 'ticket') {
    return `SELECT 1 FROM attachments a JOIN tickets t ON t.id = a.target_id
      JOIN users u ON ${activeActor}
      WHERE a.id = ? AND a.target_type = 'ticket' AND a.target_id = ?
      AND ${visibleTicket} AND (a.uploader_id = u.id OR ${staffTicket})`;
  }
  return `SELECT 1 FROM attachments a JOIN catalog_requests r ON r.id = a.target_id
    JOIN users u ON ${activeActor}
    WHERE a.id = ? AND a.target_type = 'request' AND a.target_id = ?
    AND ${visibleRequest} AND (a.uploader_id = u.id OR ${requestManage})`;
}

async function markPending(
  ctx: Context, row: AttachmentRow, holdReason: string, scanner: string,
  hash: string, byteSize: number, at: string,
) {
  await statement(ctx, `UPDATE attachments SET hold_reason = ?, rejection_reason = NULL,
    inspected_sha256 = ?, inspected_size = ?, inspected_type = ?, scanner = ?,
    inspection_attempts = inspection_attempts + 1, inspected_at = ?, version = version + 1
    WHERE id = ? AND status = 'pending'`,
  holdReason, hash, byteSize, row.content_type, scanner, at, row.id).run();
}

async function markRejected(
  ctx: Context, row: AttachmentRow, reason: string, scanner: string,
  hash: string, byteSize: number, at: string,
) {
  await statement(ctx, `UPDATE attachments SET status = 'rejected', hold_reason = NULL,
    rejection_reason = ?, object_key = NULL, inspected_sha256 = ?, inspected_size = ?,
    inspected_type = ?, scanner = ?, inspection_attempts = inspection_attempts + 1,
    inspected_at = ?, version = version + 1
    WHERE id = ? AND status = 'pending'`,
  reason, hash, byteSize, row.content_type, scanner, at, row.id).run();
}

/** The row after an inspection. Retention may have deleted it in the meantime. */
async function inspectedAttachment(ctx: Context, row: AttachmentRow) {
  return await attachmentById(ctx, row.target_type, row.target_id, row.id) ?? missing();
}

async function runInspection(
  ctx: Context, env: AttachmentEnv, row: AttachmentRow, bytes: Uint8Array,
  inspector: AttachmentInspector, now: number,
) {
  const inspected = bytes.slice();
  const promoted = bytes.slice();
  const hash = await sha256Hex(inspected);
  const at = new Date(now).toISOString();
  const scanner = cleanReason(inspector.name, 'local-adapter');
  if (hash !== row.sha256 || inspected.byteLength !== row.byte_size) {
    await markRejected(ctx, row, 'staging_hash_mismatch', scanner, hash, inspected.byteLength, at);
    return inspectedAttachment(ctx, row);
  }

  let result: AttachmentInspectionResult;
  try {
    result = await inspector.inspect({
      filename: row.filename,
      content_type: row.content_type,
      byte_size: row.byte_size,
      sha256: row.sha256,
      bytes: inspected,
    });
  } catch {
    result = { outcome: 'unavailable', reason: 'inspector_error' };
  }

  if (result.outcome === 'clean') {
    const key = attemptKey(ATTACHMENT_APPROVED_PREFIX, row.target_type, row.target_id, row.id);
    await reserveFile(ctx, key);
    try {
      // The checksum makes R2 reject a promotion if the bytes differ from the
      // bytes that were just inspected.
      await env.ATTACHMENTS.put(key, promoted, {
        sha256: row.sha256,
        httpMetadata: { contentType: row.content_type },
        customMetadata: {
          attachment_id: row.id,
          sha256: row.sha256,
          scanner,
        },
      });
    } catch {
      await settleFile(ctx, env.ATTACHMENTS, key);
      await markPending(ctx, row, 'promotion_failed', scanner, hash, inspected.byteLength, at);
      return inspectedAttachment(ctx, row);
    }
    try {
      await statement(ctx, `UPDATE attachments SET status = 'approved', object_key = ?,
      hold_reason = NULL, rejection_reason = NULL, inspected_sha256 = ?, inspected_size = ?,
      inspected_type = ?, scanner = ?, inspection_attempts = inspection_attempts + 1,
      inspected_at = ?, promoted_at = ?, version = version + 1
      WHERE id = ? AND status = 'pending' AND ${FILE_RESERVED}`,
    key, row.sha256, row.byte_size, row.content_type, scanner, at, at, row.id, key).run();
    } finally {
      // Also when the answer was lost: only a recorded object stays.
      await settleFile(ctx, env.ATTACHMENTS, key);
    }
  } else if (result.outcome === 'rejected') {
    await markRejected(ctx, row, cleanReason(result.reason, 'inspection_rejected'),
      scanner, hash, inspected.byteLength, at);
  } else {
    const hold = result.reason === 'inspector_error' ? 'scanner_error' : 'scanner_unavailable';
    await markPending(ctx, row, hold, scanner, hash, inspected.byteLength, at);
  }
  return inspectedAttachment(ctx, row);
}

export async function attachmentList(
  ctx: Context, type: AttachmentTargetType, targetId: string,
) {
  const target = await resolveTarget(ctx, type, targetId);
  const records = await rows<AttachmentRow>(statement(ctx, `SELECT ${attachmentSelect()}
    WHERE a.target_type = ? AND a.target_id = ? AND (? = 1 OR a.visibility = 'public')
    ORDER BY a.created_at DESC, a.id DESC LIMIT 101`,
  type, targetId, target.can_manage ? 1 : 0));
  const usage = await statement(ctx, `SELECT count(*) AS count,
    coalesce(sum(byte_size), 0) AS bytes FROM attachments
    WHERE target_type = ? AND target_id = ? AND status != 'rejected'
      AND (? = 1 OR visibility = 'public')`,
  type, targetId, target.can_manage ? 1 : 0).first<{ count: number; bytes: number }>();
  return json({
    attachments: records.slice(0, 100).map(publicAttachment),
    truncated: records.length > 100,
    can_manage: Boolean(target.can_manage),
    usage: { count: usage?.count ?? 0, bytes: usage?.bytes ?? 0 },
    policy: policyView(),
  });
}

export async function attachmentUpload(
  ctx: Context, env: AttachmentEnv, type: AttachmentTargetType, targetId: string,
  options: AttachmentOptions = {},
) {
  const operation = ctx.request.headers.get('idempotency-key');
  if (!operation || !uuid.test(operation)) {
    throw new HttpError(400, 'OPERATION_ID_REQUIRED', '有効な操作IDが必要です。');
  }
  const target = await resolveTarget(ctx, type, targetId);
  const metadata = uploadMetadata(ctx.request);
  if (metadata.visibility === 'private' && !target.can_manage) return forbidden();
  const bytes = await readBody(ctx.request);
  const hash = await sha256Hex(bytes);
  const id = operation;
  const key = attemptKey(ATTACHMENT_QUARANTINE_PREFIX, type, targetId, id);
  const input = [type, targetId, metadata.filename, metadata.contentType, bytes.byteLength,
    hash, metadata.visibility];

  // Do not overwrite the quarantine object for a conflicting reuse of an
  // operation id. commit() will still perform the authoritative check; this
  // keeps a pending row's staging bytes intact in the common retry case.
  const replay = await statement(ctx, `SELECT request_hash FROM operations
    WHERE actor_id = ? AND operation_id = ?`, ctx.actor.id, id)
    .first<{ request_hash: string }>();
  if (replay) {
    if (replay.request_hash !== await operationFingerprint('attachment.upload', input)) {
      return conflict();
    }
    const row = await attachmentById(ctx, type, targetId, id);
    // Retention may have deleted it since.
    if (!row) return missing();
    return json({
      operationId: id, targetId: id, replay: true,
      attachment: publicAttachment(row), policy: policyView(),
    });
  }

  const gate = `${uploadGate(type)} AND ${FILE_RESERVED}`;
  const gateArgs = [...uploadGateArgs(ctx, targetId, metadata.visibility, bytes.byteLength), key];
  let result;
  await reserveFile(ctx, key);
  try {
    await env.ATTACHMENTS.put(key, bytes, {
      sha256: hash,
      httpMetadata: { contentType: metadata.contentType },
      customMetadata: { attachment_id: id, sha256: hash, uploader: ctx.actor.id },
    });
    result = await commit(ctx, {
      action: 'attachment.upload', target: id,
      input,
      gate, gateArgs,
      detail: `json_object('targetType',?,'targetId',?,'contentType',?,
        'byteSize',?,'sha256',?,'visibility',?,'stagingKey',?)`,
      detailArgs: [type, targetId, metadata.contentType, bytes.byteLength,
        hash, metadata.visibility, key],
      write: (event, now) => [statement(ctx, `INSERT INTO attachments
        (id, target_type, target_id, uploader_id, filename, content_type, byte_size,
         sha256, visibility, status, staging_key, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?
        WHERE EXISTS (${gate}) AND ${committed}`,
      id, type, targetId, ctx.actor.id, metadata.filename, metadata.contentType,
      bytes.byteLength, hash, metadata.visibility, key, now, ...gateArgs, event)],
    });
  } finally {
    // A failed or repeated request did not record this object.
    await settleFile(ctx, env.ATTACHMENTS, key);
  }

  let row = await attachmentById(ctx, type, targetId, id);
  if (!row) return missing();
  if (row.status === 'pending') {
    row = await runInspection(ctx, env, row, bytes,
      options.inspector ?? syntheticAttachmentInspector, options.now ?? Date.now());
  }
  return json({
    ...result,
    attachment: publicAttachment(row),
    policy: policyView(),
  }, result.replay ? 200 : 201);
}

export async function attachmentInspect(
  ctx: Context, env: AttachmentEnv, type: AttachmentTargetType, targetId: string,
  attachmentId: string, options: AttachmentOptions = {},
) {
  if (!uuid.test(attachmentId)) return missing();
  const target = await resolveTarget(ctx, type, targetId);
  const row = await attachmentById(ctx, type, targetId, attachmentId);
  if (!row) return missing();
  if (row.visibility === 'private' && !target.can_manage) return missing();
  if (row.status === 'approved') {
    return json({ attachment: publicAttachment(row), policy: policyView(), replay: true });
  }
  if (row.status === 'rejected') {
    throw new HttpError(409, 'ATTACHMENT_REJECTED',
      '検査で拒否されたファイルは再検査できません。修正したファイルを再添付してください。');
  }
  if (row.uploader_id !== ctx.actor.id && !target.can_manage) return forbidden();

  const result = await commit(ctx, {
    action: 'attachment.inspect', target: attachmentId,
    input: [type, targetId, attachmentId],
    gate: inspectGate(type), gateArgs: [ctx.actor.id, attachmentId, targetId],
    detail: `json_object('targetType',?,'targetId',?,'attachmentId',?)`,
    detailArgs: [type, targetId, attachmentId],
    write: () => [],
  });

  const staging = await env.ATTACHMENTS.get(row.staging_key);
  if (!staging) {
    await statement(ctx, `UPDATE attachments SET hold_reason = 'staging_missing',
      inspected_at = ?, version = version + 1 WHERE id = ? AND status = 'pending'`,
    new Date(options.now ?? Date.now()).toISOString(), row.id).run();
    throw new HttpError(409, 'ATTACHMENT_STAGING_MISSING',
      '隔離領域のファイルが見つかりません。再添付してください。');
  }
  const bytes = new Uint8Array(await staging.arrayBuffer());
  const final = await runInspection(ctx, env, row, bytes,
    options.inspector ?? syntheticAttachmentInspector, options.now ?? Date.now());
  return json({
    ...result,
    attachment: publicAttachment(final),
    policy: policyView(),
  });
}

function clampTtl(value: number | undefined) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return ATTACHMENT_SIGNED_URL_TTL_SECONDS;
  }
  return Math.min(300, Math.max(5, Math.floor(value)));
}

function base64Url(bytes: Uint8Array) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(value: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new HttpError(403, 'DOWNLOAD_TOKEN_INVALID', 'リンクが無効です。');
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const binary = atob(base64 + '==='.slice((base64.length + 3) % 4));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    throw new HttpError(403, 'DOWNLOAD_TOKEN_INVALID', 'リンクが無効です。');
  }
}

async function signingKey(env: AttachmentEnv) {
  const secret = env.ATTACHMENT_SIGNING_KEY;
  if (typeof secret !== 'string' || secret.length < 16) {
    throw new HttpError(500, 'ATTACHMENT_SIGNING_KEY_MISSING',
      'ローカル添付の署名鍵が設定されていません。');
  }
  let key = signingKeys.get(secret);
  if (!key) {
    key = crypto.subtle.digest('SHA-256', new TextEncoder().encode(`surf-attachments-v1:${secret}`))
      .then((digest) => crypto.subtle.importKey('raw', digest,
        { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']));
    signingKeys.set(secret, key);
  }
  return key;
}

async function sessionBinding(ctx: Context) {
  return (await sha256Hex(new TextEncoder().encode(ctx.session))).slice(0, 24);
}

async function signToken(env: AttachmentEnv, payload: TokenPayload) {
  const key = await signingKey(env);
  const body = base64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${base64Url(new Uint8Array(signature))}`;
}

async function verifyToken(env: AttachmentEnv, token: string, now: number) {
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new HttpError(403, 'DOWNLOAD_TOKEN_INVALID', 'ダウンロードリンクが無効です。');
  }
  const key = await signingKey(env);
  let valid = false;
  try {
    valid = await crypto.subtle.verify('HMAC', key, fromBase64Url(parts[1]),
      new TextEncoder().encode(parts[0]));
  } catch {
    valid = false;
  }
  if (!valid) throw new HttpError(403, 'DOWNLOAD_TOKEN_INVALID', 'ダウンロードリンクが無効です。');

  let payload: TokenPayload;
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fromBase64Url(parts[0])));
  } catch {
    throw new HttpError(403, 'DOWNLOAD_TOKEN_INVALID', 'ダウンロードリンクが無効です。');
  }
  if (!payload || payload.v !== 1 || typeof payload.a !== 'string' ||
    (payload.t !== 'ticket' && payload.t !== 'request') || typeof payload.i !== 'string' ||
    typeof payload.u !== 'string' || typeof payload.s !== 'string' ||
    !Number.isSafeInteger(payload.e) || typeof payload.issueEventId !== 'string' ||
    !uuid.test(payload.issueEventId)) {
    throw new HttpError(403, 'DOWNLOAD_TOKEN_INVALID', 'ダウンロードリンクが無効です。');
  }
  if (payload.e <= Math.floor(now / 1000)) {
    throw new HttpError(403, 'DOWNLOAD_TOKEN_EXPIRED', 'ダウンロードリンクの有効期限が切れました。');
  }
  return payload;
}

function downloadPath(type: AttachmentTargetType, targetId: string, attachmentId: string) {
  const collection = type === 'ticket' ? 'tickets' : 'requests';
  return `/api/v1/${collection}/${encodeURIComponent(targetId)}/attachments/${encodeURIComponent(attachmentId)}/download`;
}

export async function attachmentSign(
  ctx: Context, env: AttachmentEnv, type: AttachmentTargetType, targetId: string,
  attachmentId: string, options: AttachmentOptions = {},
) {
  if (!uuid.test(attachmentId)) return missing();
  const target = await resolveTarget(ctx, type, targetId);
  const row = await attachmentById(ctx, type, targetId, attachmentId);
  if (!row) return missing();
  if (row.visibility === 'private' && !target.can_manage) return missing();
  if (row.status !== 'approved') {
    throw new HttpError(409, 'ATTACHMENT_NOT_READY',
      '添付ファイルはまだ検査待ちです。検査が完了してからダウンロードしてください。');
  }
  const now = options.now ?? Date.now();
  const ttl = clampTtl(options.ttlSeconds);
  const expires = Math.floor(now / 1000) + ttl;
  await signingKey(env);
  const binding = await sessionBinding(ctx);
  const issueEventId = await recordExport(ctx, {
    action: 'attachment.download.issue',
    target: row.id,
    detail: { targetType: type, targetId },
  });
  const token = await signToken(env, {
    v: 1,
    a: row.id,
    t: type,
    i: targetId,
    u: ctx.actor.id,
    s: binding,
    e: expires,
    issueEventId,
  });
  return json({
    download: {
      url: `${downloadPath(type, targetId, row.id)}?token=${encodeURIComponent(token)}`,
      expires_at: new Date(expires * 1000).toISOString(),
      expires_in: ttl,
      attachment: publicAttachment(row),
    },
  });
}

function contentDisposition(filename: string) {
  const fallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(/['()*]/g,
    (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * Minimal route adapter. The integration workstream can call this before or
 * after its existing dispatch; it returns undefined for paths it does not own.
 */
export async function attachmentRoute(
  ctx: Context, env: AttachmentEnv, url: URL,
): Promise<Response | undefined> {
  const prefix = '/api/v1/';
  if (!url.pathname.startsWith(prefix)) return undefined;
  const path = url.pathname.slice(prefix.length).split('/');
  if (path.some((part) => part === '') || path.length < 3 || path[2] !== 'attachments') {
    return undefined;
  }
  const collection = path[0];
  const type: AttachmentTargetType | null = collection === 'tickets' ? 'ticket'
    : collection === 'requests' ? 'request' : null;
  const targetId = path[1];
  if (!type || !uuid.test(targetId)) return undefined;
  const method = ctx.request.method;

  if (path.length === 3) {
    if (method === 'GET') return attachmentList(ctx, type, targetId);
    if (method === 'POST') return attachmentUpload(ctx, env, type, targetId);
    return undefined;
  }
  if (path.length !== 5 || !uuid.test(path[3])) return undefined;
  const attachmentId = path[3];
  const action = path[4];
  if (action === 'inspect' && method === 'POST') {
    return attachmentInspect(ctx, env, type, targetId, attachmentId);
  }
  if (action === 'download' && method === 'POST') {
    return attachmentSign(ctx, env, type, targetId, attachmentId);
  }
  if (action === 'download' && method === 'GET') {
    return attachmentDownload(ctx, env, type, targetId, attachmentId, url);
  }
  return undefined;
}

export async function attachmentDownload(
  ctx: Context, env: AttachmentEnv, type: AttachmentTargetType, targetId: string,
  attachmentId: string, url?: URL, options: AttachmentOptions = {},
) {
  if (!uuid.test(attachmentId)) return missing();
  const requestUrl = url ?? new URL(ctx.request.url);
  const token = requestUrl.searchParams.get('token') ?? '';
  if (!token) throw new HttpError(403, 'DOWNLOAD_TOKEN_INVALID', 'ダウンロードリンクが無効です。');
  const payload = await verifyToken(env, token, options.now ?? Date.now());
  if (payload.a !== attachmentId || payload.t !== type || payload.i !== targetId ||
    payload.u !== ctx.actor.id || payload.s !== await sessionBinding(ctx)) {
    throw new HttpError(403, 'DOWNLOAD_TOKEN_INVALID', 'ダウンロードリンクが無効です。');
  }

  // Re-evaluate the current session and target visibility on every download.
  const target = await resolveTarget(ctx, type, targetId);
  const row = await attachmentById(ctx, type, targetId, attachmentId);
  if (!row) return missing();
  if (row.visibility === 'private' && !target.can_manage) return missing();
  if (row.status !== 'approved' || !row.object_key) {
    throw new HttpError(409, 'ATTACHMENT_NOT_READY', '添付ファイルはまだ取得できません。');
  }

  const object = await env.ATTACHMENTS.get(row.object_key);
  if (!object) {
    throw new HttpError(409, 'ATTACHMENT_UNAVAILABLE', '保存済みのファイルを取得できません。');
  }
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (bytes.byteLength !== row.byte_size) {
    throw new HttpError(409, 'ATTACHMENT_CORRUPTED', 'ファイルのサイズが記録と一致しません。');
  }
  const hash = await sha256Hex(bytes);
  if (hash !== row.sha256 || (row.inspected_sha256 !== null && hash !== row.inspected_sha256)) {
    throw new HttpError(409, 'ATTACHMENT_CORRUPTED', 'ファイルのハッシュが記録と一致しません。');
  }

  const response = new Response(bytes, {
    status: 200,
    headers: {
      'content-type': row.content_type,
      'content-length': String(bytes.byteLength),
      'content-disposition': contentDisposition(row.filename),
      'cache-control': 'private, no-store, max-age=0',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
      'x-attachment-sha256': row.sha256,
    },
  });
  await recordExport(ctx, {
    action: 'attachment.download',
    target: row.id,
    detail: { targetType: type, targetId, issueEventId: payload.issueEventId },
  });
  return response;
}
