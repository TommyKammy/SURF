import type { AssistProvider, Observation } from './assist-provider.js';
import type { Db } from './assist-common.js';
import { usageOf } from './assist-rates.js';
import { ExternalNotApprovedError, isExternalApproved, type ExternalPurpose } from './assist-external.js';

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

// A failed reservation gate may be caused by the stop or by missing approval.
// The stop wins when both apply.
export const blockedConflict = (db: Db, provider: AssistProvider, purpose: ExternalPurpose) =>
  async (error: unknown): Promise<never> => {
    if ((error as { code?: string }).code === 'CONFLICT') {
      if (await isAssistPaused(db)) throw new AssistPausedError();
      if (!await isExternalApproved(db, provider, purpose)) throw new ExternalNotApprovedError();
    }
    throw error;
  };

// Record the attempt even when the provider refuses or returns unusable text.
// Validation before dispatch consumes a reservation, but is not a network call.
export async function metered<T>(db:Db,id:string,purpose:'reply'|'routing'|'draft'|'knowledge',
  approvalPurpose:ExternalPurpose,provider:AssistProvider,model:string,
  send:(observation:Observation)=>Promise<T>):Promise<T> {
  const observation:Observation={};
  let success=0;
  try {
    // Last check before the network, shared by every feature.
    if (await isAssistPaused(db)) throw new AssistPausedError();
    if (!await isExternalApproved(db, provider, approvalPurpose)) throw new ExternalNotApprovedError();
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
