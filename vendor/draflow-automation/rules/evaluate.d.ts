import { Collector } from './collector.js';
import { type CheckedDefinition } from './definition.js';
import { type InputValues } from './input.js';
import type { DecisionIssue } from './issues.js';
import { type RuleLimits } from './limits.js';
import type { Condition, JsonObject, JsonValue, Operator, ResolvedRuleDefinition, RuleDefinition, Scalar } from './types.js';
/**
 * `conditions` (the default) records each condition's outcome without values.
 * `conditionsWithValues` also records the input value each evaluated leaf read;
 * enable it only where the host may show input values, never in a browser by
 * default. `none` records nothing.
 */
export type TraceMode = 'none' | 'conditions' | 'conditionsWithValues';
export interface EvaluationOptions {
    /** Host-set limits. A definition can never change them. */
    limits?: Partial<RuleLimits>;
    trace?: TraceMode;
}
/** `skipped`: short-circuiting left the condition unevaluated. Its outcome is not guessed. */
export type ConditionOutcome = 'true' | 'false' | 'skipped' | 'invalid';
export interface TraceEntry {
    /** JSON Pointer of the condition in the definition; also its ID. */
    path: string;
    op: Operator | 'all' | 'any';
    /** Input field ID, for leaf conditions. */
    field?: string;
    result: ConditionOutcome;
    /**
     * `conditionsWithValues` only: the input value an evaluated leaf read. Absent when
     * the field was missing or the leaf was skipped. Constants are not repeated here;
     * `path` locates them in the pinned definition.
     */
    value?: Scalar | null;
    /** Set when `value` was cut to `maxTraceStringLength`. */
    truncated?: true;
}
export interface DecisionTrace {
    /** Every condition of `when`, in document order. */
    conditions: TraceEntry[];
}
/** What the decision was made with. Diagnostic and audit data, not proof of approval or authority. */
export interface DecisionEvidence {
    definition: {
        id: string;
        revision: number;
        contentDigest: string;
    };
    semanticsVersion: string;
    inputSchema: {
        id: string;
        revision: number;
    };
    outputSchema?: {
        id: string;
        revision: number;
    };
    dependencies: {
        id: string;
        revision: number;
        contentDigest: string;
    }[];
}
/**
 * The outcome of one evaluation. `invalid` is never a kind of `notMatched`: hosts
 * must route it to an explicit error path. `output` is a copy of `then`, present
 * exactly when the rule matched and has a `then`, whatever its value (`false`, `0`,
 * `""` and `null` included).
 */
export type RuleResult = {
    status: 'matched';
    value: true;
    output?: JsonValue;
    evidence: DecisionEvidence;
    trace?: DecisionTrace;
} | {
    status: 'notMatched';
    value: false;
    output?: never;
    evidence: DecisionEvidence;
    trace?: DecisionTrace;
} | {
    status: 'invalid';
    issues: DecisionIssue[];
    output?: never;
    evidence?: DecisionEvidence;
    trace?: DecisionTrace;
};
export type Outcome = 'true' | 'false' | 'invalid';
/**
 * Evaluates a rule purely: checks the whole definition, then the whole input,
 * then evaluates `when` in array order, short-circuiting `all` at the first false
 * and `any` at the first true. Reads only its arguments, never changes them, and
 * never throws: anything unexpected becomes `invalid`.
 */
export declare function evaluateRule(resolved: ResolvedRuleDefinition, input: JsonObject, options?: EvaluationOptions): RuleResult;
/** The parts of a checked definition its evidence names; rules and decision tables share them. */
type EvidenceSource = Pick<CheckedDefinition, 'contentDigest'> & {
    definition: Pick<RuleDefinition, 'id' | 'revision' | 'semanticsVersion' | 'inputSchema' | 'outputSchema'>;
};
export declare function evidenceOf({ definition, contentDigest }: EvidenceSource): DecisionEvidence;
/** Evaluates a checked definition; every condition, field and constant is known to be valid. */
export declare class Evaluator {
    #private;
    readonly values: InputValues;
    readonly maxTraceStringLength: number;
    readonly issues: Collector;
    readonly trace: TraceEntry[] | undefined;
    constructor(values: InputValues, mode: TraceMode, maxTraceStringLength: number, issues: Collector);
    condition(condition: Condition, path: string): Outcome;
    /** Records a condition and everything under it as `skipped`. */
    skip(condition: Condition, path: string): void;
}
export {};
