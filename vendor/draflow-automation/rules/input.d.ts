import { type Collector } from './collector.js';
import type { RuleLimits } from './limits.js';
import type { FieldSchema, Scalar } from './types.js';
/** Input values by field ID. A field is absent from the map exactly when it is missing from the input. */
export type InputValues = ReadonlyMap<string, Scalar | null>;
/**
 * Checks the whole input against the input schema before any condition is
 * evaluated, so a wrong value in a field no branch reads is still an error.
 * Reads own data properties only, so no getter runs, and copies the values out:
 * evaluation never touches `input` again. Returns the values, or `undefined` when
 * anything is wrong. Issues name the field when its key is a valid field ID and
 * never carry a value.
 */
export declare function readInput(input: unknown, fields: {
    readonly [id: string]: FieldSchema;
}, limits: RuleLimits, issues: Collector): InputValues | undefined;
