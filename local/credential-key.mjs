// Shared issuance and CLI validation for machine credentials stored in company
// key settings. Callers choose only the token prefix; the secret is written to
// a new 0600 file and never printed.
import { createHash, randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { companyOptions } from './company.mjs';

export const KEY_DAY_MS = 86_400_000;

export async function issueCredentialKey({ prefix, company, expiresAt, output }) {
  if (typeof company !== 'string') throw new Error('Invalid SURF company or mode');
  companyOptions({ id: company });
  if (!Number.isSafeInteger(expiresAt)) throw new Error('Invalid expiration');
  const now = Date.now();
  if (expiresAt <= now) throw new Error('Expected a future expiration');
  if (expiresAt - now > 366 * KEY_DAY_MS) throw new Error('Expiration must be within 366 days');
  const token = prefix + randomBytes(32).toString('hex');
  const digest = createHash('sha256').update(company + ':' + token).digest('hex');
  const entry = { digest, expiresAt };
  await writeFile(output, token, { flag: 'wx', mode: 0o600 });
  return entry;
}

export function parseExpirationArgument(expiry) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(expiry)) {
    throw new Error('Use UTC ISO-8601 expiration such as 2027-01-01T00:00:00Z');
  }
  const expiresAt = Date.parse(expiry);
  const iso = Number.isFinite(expiresAt) ? new Date(expiresAt).toISOString() : '';
  if (!Number.isFinite(expiresAt) || (iso !== expiry && iso.replace(/\.000Z$/, 'Z') !== expiry)) {
    throw new Error('Invalid expiration');
  }
  return expiresAt;
}
