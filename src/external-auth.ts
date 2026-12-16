// Separate from Company.clients (summary only). Trusted server configuration
// supplies the grant. No customer data or browser session belongs in a key.
import type { Grant } from './external-contract.js';

export type ExternalClient = {
  grant: Grant;
  perMinute: number;
  keys: readonly { digest:string; expiresAt:number }[];
};

// Return the policy capped by the selected key's lifetime. Admission still
// requires the operation scope, current ACL, quota and audit in the handler.
export async function authenticateExternal(headers: Headers, company: string, clients: readonly ExternalClient[], now: number) {
  const match = /^Bearer (surf_ext_v1_[a-f0-9]{64})$/.exec(headers.get('authorization') ?? '');
  if (!match || headers.has('cookie') || !Number.isSafeInteger(now) || !clients.length || clients.length > 32) return null;
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(company + ':' + match[1]));
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual(a:ArrayBuffer, b:Uint8Array):boolean };
  const ids = new Set<string>();
  const digests = new Set<string>();
  let result = null;
  for (const { grant, keys, perMinute } of clients) {
    if (grant.company !== company || ids.has(grant.client) || !Number.isSafeInteger(grant.expiresAt)
        || !Number.isInteger(perMinute) || perMinute < 1 || perMinute > 600
        || !Array.isArray(keys) || keys.length < 1 || keys.length > 2) return null;
    ids.add(grant.client);
    for (const [index,key] of keys.entries()) {
      if (typeof key.digest !== 'string' || !/^[a-f0-9]{64}$/.test(key.digest) || digests.has(key.digest)
          || !Number.isSafeInteger(key.expiresAt) || (index === 1 && key.expiresAt >= keys[0].expiresAt)) return null;
      digests.add(key.digest);
      const expected = Uint8Array.from(key.digest.match(/../g)!, (pair:string) => parseInt(pair,16));
      const expiresAt = Math.min(grant.expiresAt,key.expiresAt);
      if (subtle.timingSafeEqual(hash,expected) && grant.enabled === true && now < expiresAt) {
        result = { grant:{...grant,expiresAt}, perMinute };
      }
    }
  }
  return result;
}
