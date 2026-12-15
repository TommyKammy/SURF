import { type IssueCode, type IssueReason, type Path } from './issues.js';
export declare function isDangerousKey(key: string): boolean;
export declare function isPlainObject(value: unknown): value is Record<string, unknown>;
export interface PlainDataLimits {
    maxStringLength: number;
    /** JSON levels allowed below the root. */
    maxNesting: number;
    /** UTF-8 bytes of the value as compact JSON. */
    maxBytes: number;
}
/**
 * Checks, without reading any property through a getter, that `root` is JSON data:
 * plain objects and dense arrays of own enumerable data properties, finite numbers,
 * strings no longer than `maxStringLength`, no prototype-reaching keys, and a tree:
 * an object or array reached twice is a cycle or a shared reference. Data parsed
 * from JSON never shares values, and rejecting sharing keeps every later walk over
 * the definition linear in its size instead of exponential in its depth.
 * Values nested more than `maxNesting` levels below `root` are reported and not
 * visited, and the walk stops as soon as the JSON size passes `maxBytes`, so a
 * hostile document costs time and memory in proportion to those bounds.
 * Iterative, so deep nesting cannot overflow the stack.
 *
 * Proxies cannot be told apart from plain objects in JavaScript; callers pass data
 * they parsed or built themselves.
 */
export declare function checkPlainData(root: unknown, rootPath: Path, limits: PlainDataLimits, report: (code: IssueCode, reason: IssueReason, path: string) => void, code: IssueCode): boolean;
