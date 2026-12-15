import { type Collector } from './collector.js';
import type { Path } from './issues.js';
import type { RuleLimits } from './limits.js';
import type { FieldSchema, JsonValue, ValueSchema } from './types.js';
/** Validates a document ID and revision pair, as found on input and output schemas. */
export declare function checkIdentity(value: Record<string, unknown>, path: Path, issues: Collector): void;
/**
 * Validates the input schema. Returns the fields that are themselves valid, so
 * conditions can still be checked against them, or `undefined` when the field
 * list itself cannot be read.
 */
export declare function validateInputSchema(value: unknown, path: Path, limits: RuleLimits, issues: Collector): Map<string, FieldSchema> | undefined;
type SchemaPosition = 'root' | 'property' | 'items';
/**
 * Validates an output value schema. `root` also carries an ID and revision;
 * `property` must state `required` and `nullable`. Returns the schema when valid.
 */
export declare function validateValueSchema(value: unknown, path: Path, position: SchemaPosition, depth: number, limits: RuleLimits, issues: Collector): ValueSchema | undefined;
/** Checks a constant output against a valid schema. */
export declare function checkConstant(value: JsonValue, schema: ValueSchema, path: Path, issues: Collector): void;
export {};
