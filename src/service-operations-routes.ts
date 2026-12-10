/**
 * Stage 2-3 service operations entry point.
 *
 * The normal Worker entry (src/index.ts) keeps its existing dispatch and only
 * needs one extra mount before its final fallback:
 *
 *   const operations = await serviceOperationsRoute(ctx, url);
 *   if (operations !== undefined) return operations;
 *   return moduleRoute(ctx, url) ?? missing();
 *
 * This module owns no tables or business rules of its own. It only composes the
 * already implemented desk/KB/label router with the Stage 3 delivery/work-job/
 * support-proposal router so both stay behind the same existing authentication,
 * authorization, Origin, Idempotency-Key and audit flow.
 */
import { deliveryRoute } from './delivery.js';
import { deskRoute } from './desk.js';
import type { Context } from './store.js';

/**
 * Returns `undefined` when neither module owns the request. `deskRoute` uses
 * `undefined` and `deliveryRoute` uses `null` for that case; this wrapper keeps
 * the single `undefined` contract expected by the normal router fallback.
 */
export async function serviceOperationsRoute(
  ctx: Context, url: URL,
): Promise<Response | undefined> {
  const desk = await deskRoute(ctx, url);
  if (desk !== undefined) return desk;
  const delivery = await deliveryRoute(ctx, url);
  return delivery ?? undefined;
}
