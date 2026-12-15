import type { JsonValue } from './types.js';
/**
 * Copies a checked constant, so a host that changes an output cannot change the
 * definition it came from or another evaluation's output. The constant is plain
 * JSON data with no shared values, nested no deeper than the definition limits.
 */
export declare function copyJson(value: JsonValue): JsonValue;
