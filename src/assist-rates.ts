// Loaded directly by Node from local/, so only type imports are allowed here.
import type { AssistProvider } from './assist-provider.js';

// Standard short-context USD per million tokens. Go is a reference
// valuation at Console rates, not the customer's incremental invoice.
export const rates = {
  openai: { input:1, cached:0.05, output:5 },
  'opencode-go': { input:0.12, cached:0.0024, output:0.48 },
};

export function usageOf(provider: AssistProvider, raw: unknown) {
  const usage = raw as {prompt_tokens:number; completion_tokens:number; total_tokens?:number;
    prompt_tokens_details?:{cached_tokens?:number}; prompt_cache_hit_tokens?:number} | null;
  const input = usage?.prompt_tokens;
  const output = usage?.completion_tokens;
  const cached = usage?.prompt_tokens_details?.cached_tokens ?? usage?.prompt_cache_hit_tokens ?? 0;
  if (![input,output,cached].every(n => typeof n==='number' && Number.isSafeInteger(n) && n>=0 && n<=100000000) || !input || !output || cached>input
    || (usage?.total_tokens != null && input+output !== usage.total_tokens)) return null;
  const r = rates[provider];
  return { input,output,cached, usd:((input-cached)*r.input + cached*r.cached + output*r.output)/1e6 };
}
