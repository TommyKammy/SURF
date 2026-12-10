import { HttpError } from './http.js';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ATTACHMENTS: R2Bucket;
  ATTACHMENT_SIGNING_KEY: string;
}

export type Role = 'requester' | 'agent' | 'admin';
export type Actor = { id: string; role: Role; name: string; department: string | null; authz_version: number };
export const unauthenticated = () => new HttpError(401, 'AUTH_REQUIRED', 'サインインが必要です。');
