/**
 * Limits the host sets through options. A definition can never change them.
 * Byte sizes are UTF-8 bytes of compact JSON, as `JSON.stringify` writes it.
 */
export interface RuleLimits {
    /** Nesting depth of `all`/`any` groups, and of object/array output schemas. */
    maxDepth: number;
    /** Conditions in one definition, groups and leaves together. */
    maxConditions: number;
    /** Values in one `in` list. */
    maxInValues: number;
    /** Length, in UTF-16 code units, of any string in a definition or input. */
    maxStringLength: number;
    /** Fields in an input schema, and keys in an input. */
    maxInputFields: number;
    /** Size of the definition document. */
    maxDefinitionBytes: number;
    /** Size of the input. */
    maxInputBytes: number;
    /** Size of the constant output (`then`). */
    maxOutputBytes: number;
    /** Length, in UTF-16 code units, beyond which a string in a value-carrying trace is cut. */
    maxTraceStringLength: number;
}
export declare const DEFAULT_RULE_LIMITS: Readonly<RuleLimits>;
/**
 * JSON nesting allowed anywhere in a definition, derived from `maxDepth`. A group
 * level takes two JSON levels (`all`, index), and a leaf and its `in` list four
 * more; output schemas take two per level. The margin covers the document root.
 */
export declare function maxNesting(limits: RuleLimits): number;
/** Issues collected for one call. Further issues are summarised as `too_many_issues`. */
export declare const MAX_ISSUES = 100;
/** Merges host overrides over the defaults; `undefined` when an override is not a positive safe integer. */
export declare function resolveLimits(overrides: Partial<RuleLimits> | undefined): RuleLimits | undefined;
