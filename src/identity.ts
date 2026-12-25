import { HttpError } from './http.js';

export interface Env {
  SURF_ENVIRONMENT?: string;
  SURF_COMPANY?: string;
  SURF_UNSCOPED_PERSISTENCE?: string;
  DB: D1Database;
  POLICY_EMBEDDINGS?: Fetcher;
  POLICY_OCR_ASSETS?: Fetcher;
  SURF_QUALITY_REPORT?: string;
  SURF_MONITOR_DEMO?: string;
  SURF_DIALOG_COMPARISON?: string;
  OPENAI_API_KEY?: string;
  OPENCODE_GO_API_KEY?: string;
  ASSETS: Fetcher;
  ATTACHMENTS: R2Bucket;
  ATTACHMENT_SIGNING_KEY: string;
  /** Local mock signing secret for Slack / Teams events (src/integrations/chat.ts). */
  CHAT_SIGNING_SECRET?: string;
}

export type Role = 'requester' | 'agent' | 'admin';
export type Actor = { id: string; role: Role; name: string; department: string | null; authz_version: number };
export const unauthenticated = () => new HttpError(401, 'AUTH_REQUIRED', 'サインインが必要です。');
