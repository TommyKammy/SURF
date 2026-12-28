/** Shared JSON body limits for entry validation and handler jsonInput calls. */
export const DEFAULT_JSON_BODY_LIMIT = 48 * 1024;
export const POLICY_JSON_BODY_LIMIT = 8 * 1024 * 1024;
export const ASSET_REVIEW_IMPORT_JSON_BODY_LIMIT = 6 * 1024 * 1024;
export const CHAT_EVENT_BODY_LIMIT = 64 * 1024;

const entryLimits: Readonly<Record<string, number>> = Object.freeze({
  'POST /api/v1/policies': POLICY_JSON_BODY_LIMIT,
  'POST /api/v1/asset-review/import': ASSET_REVIEW_IMPORT_JSON_BODY_LIMIT,
  'POST /api/v1/integrations/{chatSource}/events': CHAT_EVENT_BODY_LIMIT,
});

export function entryBodyLimit(method: string, path: string) {
  return entryLimits[`${method} ${path}`] ?? DEFAULT_JSON_BODY_LIMIT;
}
