#!/usr/bin/env node
// Issue a dedicated monitoring credential without printing the bearer key.
// Standard output is only the derived key element for company SURF_MONITOR.
import { issueCredentialKey, parseExpirationArgument } from './credential-key.mjs';

export async function issueMonitorKey({ company, expiresAt, output }) {
  return issueCredentialKey({ prefix: 'surf_mon_v1_', company, expiresAt, output });
}

if (import.meta.main) {
  const [company, expiry, output] = process.argv.slice(2);
  if (!company || !expiry || !output) {
    throw new Error('Usage: node local/monitor-key.mjs <company> <UTC expiry ISO> <new file>');
  }
  const expiresAt = parseExpirationArgument(expiry);
  const entry = await issueMonitorKey({ company, expiresAt, output });
  console.log(JSON.stringify(entry));
}
