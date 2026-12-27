#!/usr/bin/env node
// Issue a dedicated scheduled-work credential without printing the bearer key.
// Standard output is only the derived key element for company SURF_SCHEDULER.
import { issueCredentialKey, parseExpirationArgument } from './credential-key.mjs';

export async function issueSchedulerKey({ company, expiresAt, output }) {
  return issueCredentialKey({ prefix: 'surf_job_v1_', company, expiresAt, output });
}

if (import.meta.main) {
  const [company, expiry, output] = process.argv.slice(2);
  if (!company || !expiry || !output) {
    throw new Error('Usage: node local/scheduler-key.mjs <company> <UTC expiry ISO> <new file>');
  }
  const expiresAt = parseExpirationArgument(expiry);
  const entry = await issueSchedulerKey({ company, expiresAt, output });
  console.log(JSON.stringify(entry));
}
