import type { AssistProvider, Observation } from './assist-provider.js';
import type { Db } from './assist-common.js';

// The newest mode decides the emergency stop. It covers every external AI
// request, whether automatic or started by staff.
export const assistPaused = `EXISTS (SELECT 1 FROM assist_modes
  WHERE version=(SELECT max(version) FROM assist_modes) AND mode='paused')`;

export async function isAssistPaused(db: Db) {
  return Boolean(await db.prepare('SELECT 1 WHERE ' + assistPaused).first());
}

export class AssistPausedError extends Error {
  status = 409;
  code = 'ASSIST_PAUSED';
  constructor() {
    super('緊急停止中のため、外部AIは使えません。');
  }
}

// Name the stop when it is what refused a reservation.
export const pausedConflict = (db: Db) => async (error: unknown): Promise<never> => {
  if ((error as { code?: string }).code === 'CONFLICT' && await isAssistPaused(db)) throw new AssistPausedError();
  throw error;
};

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

// Record the attempt even when the provider refuses or returns unusable text.
// Validation before dispatch consumes a reservation, but is not a network call.
export async function metered<T>(db:Db,id:string,purpose:'reply'|'routing'|'draft'|'knowledge',
  provider:AssistProvider,model:string,send:(observation:Observation)=>Promise<T>):Promise<T> {
  const observation:Observation={};
  let success=0;
  try {
    // Last check before the network, shared by every feature.
    if (await isAssistPaused(db)) throw new AssistPausedError();
    const result=await send(observation);
    success=1;
    return result;
  } finally {
    if (observation.startedAt) {
      const usage=usageOf(provider,observation.usage);
      await db.prepare(`INSERT INTO assist_api_usage
        (request_id,purpose,provider,model,started_at,success,input,cached,output,usd)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(id,purpose,provider,model,observation.startedAt,success,
          usage?.input??null,usage?.cached??null,usage?.output??null,usage?.usd??null).run();
    }
  }
}
