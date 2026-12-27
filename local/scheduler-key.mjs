#!/usr/bin/env node
// Issue a dedicated scheduled-work credential without printing the bearer key.
// Standard output is only the derived key element for company SURF_SCHEDULER.
import { createHash, randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { companyOptions } from './company.mjs';

const DAY_MS = 86_400_000;

export async function issueSchedulerKey({ company, expiresAt, output }) {
  if (typeof company !== 'string') throw new Error('Invalid SURF company or mode');
  companyOptions({ id: company });
  if (!Number.isSafeInteger(expiresAt)) throw new Error('Invalid expiration');
  const now = Date.now();
  if (expiresAt <= now) throw new Error('Expected a future expiration');
  if (expiresAt - now > 366 * DAY_MS) throw new Error('Expiration must be within 366 days');
  const token = 'surf_job_v1_' + randomBytes(32).toString('hex');
  const digest = createHash('sha256').update(company + ':' + token).digest('hex');
  const entry = { digest, expiresAt };
  await writeFile(output, token, { flag: 'wx', mode: 0o600 });
  return entry;
}

if (import.meta.main) {
  const [company, expiry, output] = process.argv.slice(2);
  if (!company || !expiry || !output) {
    throw new Error('Usage: node local/scheduler-key.mjs <company> <UTC expiry ISO> <new file>');
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(expiry)) {
    throw new Error('Use UTC ISO-8601 expiration such as 2027-01-01T00:00:00Z');
  }
  const expiresAt = Date.parse(expiry);
  const iso = Number.isFinite(expiresAt) ? new Date(expiresAt).toISOString() : '';
  if (!Number.isFinite(expiresAt) || (iso !== expiry && iso.replace(/\.000Z$/, 'Z') !== expiry)) {
    throw new Error('Invalid expiration');
  }
  const entry = await issueSchedulerKey({ company, expiresAt, output });
  console.log(JSON.stringify(entry));
}
