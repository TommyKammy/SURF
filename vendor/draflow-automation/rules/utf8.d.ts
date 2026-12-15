/**
 * Sizes of values in compact JSON (as `JSON.stringify` writes them), in UTF-8
 * bytes. Counted directly because `TextEncoder` is not in the ES2022 library
 * and serializing a hostile document just to measure it would cost the memory
 * the limit is there to bound.
 */
/** Bytes of `value` as a JSON string, quotes and escapes included. */
export declare function jsonStringBytes(value: string): number;
/** Bytes of a JSON primitive. Numbers must be finite. */
export declare function jsonScalarBytes(value: null | boolean | number | string): number;
/** Bytes a container adds around `count` members: brackets and separating commas. */
export declare function jsonContainerBytes(count: number): number;
/** Cuts `value` to at most `length` code units without splitting a surrogate pair. */
export declare function truncate(value: string, length: number): string;
