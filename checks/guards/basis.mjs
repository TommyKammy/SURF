// Whether a recorded result still answers the question asked today.
import { createHash } from "node:crypto";

/**
 * What a result was decided on, besides the place itself: excluded or not and
 * why, which other guards are removed with it and with which tests, and whether it decides permission.
 */
export function basisOf(place, group = null, settings = "") {
  const parts = [
    place.status === "exception" ? `exception:${place.reason}` : "",
    place.note || place.mutationSkipped ? `note:${place.note ?? ""}` : "",
    place.auth ?? "", settings,
    ...(group ? [...group._matched, ...group._extra.map((l) => `${l.id}\0${JSON.stringify(l.edits.map((e) => e.to))}`)] : []),
    ...(group?.tests?.length ? [`tests:${[...group.tests].sort().join(",")}`] : []),
  ];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 12);
}

export function isCurrent(result, place) {
  if (!result || result.basis !== place.basis) return false;
  return ["found", "exception", "note"].includes(result.status);
}

/** What a run starts from: a run over part of the places keeps the other recorded results. */
export function startingResults(existing, progress, opts) {
  const results = new Map();
  if (opts.newOnly || opts.kind || opts.only || opts.sql) {
    for (const loc of existing?.locations ?? []) {
      if (loc?.kind && loc?.id) results.set(`${loc.kind}\0${loc.id}`, loc);
    }
  }
  for (const [key, loc] of progress) results.set(key, loc);
  return results;
}
