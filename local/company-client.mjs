// Issue a synthetic reporting credential without printing the bearer key.
// The JSON sent to stdout contains only the launcher's verifier and limits.
import { createHash, randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { companyOptions } from './company.mjs';

export async function issueClient({company,id,expiresAt,perMinute,output}) {
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) throw new Error('Expected a future expiration');
  const secret = randomBytes(32).toString('hex');
  const digest = createHash('sha256').update(company+':'+secret).digest('hex');
  const client = {company,id,expiresAt,perMinute,digest};
  companyOptions({id:company,reportClients:[client]});
  await writeFile(output,secret,{flag:'wx',mode:0o600});
  return client;
}

if (import.meta.main) {
  const [company,id,expiry,quota,output] = process.argv.slice(2);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(expiry)) throw new Error('Use UTC YYYY-MM-DDTHH:MM:SSZ');
  const expiresAt = Date.parse(expiry);
  if (!Number.isFinite(expiresAt) || new Date(expiresAt).toISOString() !== expiry.replace('Z','.000Z')) {
    throw new Error('Invalid expiration');
  }
  const client = await issueClient({company,id,expiresAt,perMinute:Number(quota),output});
  console.log(JSON.stringify([client]));
}
