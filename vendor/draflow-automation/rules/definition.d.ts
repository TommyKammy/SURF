import { Collector } from './collector.js';
import type { DecisionIssue, Path } from './issues.js';
import { type RuleLimits } from './limits.js';
import type { FieldSchema, ResolvedRuleDefinition, RuleDefinition, ValueSchema } from './types.js';
export declare const RULE_SCHEMA = "draflow.rule";
export declare const SEMANTICS_STRICT_1 = "strict/1";
export interface ValidationOptions {
    /** Host-set limits. A definition can never change them. */
    limits?: Partial<RuleLimits>;
}
export type ValidationResult = {
    ok: true;
} | {
    ok: false;
    issues: DecisionIssue[];
};
/**
 * Checks every part of a resolved definition before anything is evaluated, so an
 * invalid branch cannot hide behind short-circuiting. Collects all issues (up to
 * a cap) in document order; the same definition always yields the same list.
 */
export declare function validateRuleDefinition(resolved: ResolvedRuleDefinition, options?: ValidationOptions): ValidationResult;
/** A resolved definition that passed every check, with its digest read once. */
export interface CheckedDefinition<T = RuleDefinition> {
    definition: T;
    contentDigest: string;
}
/** Checks the document inside a resolved definition, adding what is wrong to `issues`. */
export type DocumentCheck = (definition: unknown, limits: RuleLimits, issues: Collector) => void;
/**
 * Checks a resolved definition against `limits`, adding what is wrong to `issues`.
 * Reads the wrapper's own data properties only, so no getter runs. Returns the
 * checked parts, or `undefined` when anything is wrong. `validate` checks the document
 * itself; other document kinds (decision tables) share the wrapper's checks through it.
 */
export declare function checkResolved<T = RuleDefinition>(resolved: unknown, limits: RuleLimits, issues: Collector, validate?: DocumentCheck): CheckedDefinition<T> | undefined;
/**
 * Checks `schemaVersion` 1 and `strict/1` semantics. An unknown format or semantics may
 * mean anything, so it is reported alone rather than guessed at; returns whether to go on.
 */
export declare function checkVersions(definition: Record<string, unknown>, issues: Collector): boolean;
/** Checks the document ID, revision and the host's descriptive properties. */
export declare function checkHeader(definition: Record<string, unknown>, issues: Collector): void;
/**
 * Checks a constant output: against its schema when the schema could be read, and
 * against `maxOutputBytes`. The definition already passed the plain-data check, so
 * the second walk can only find the output too large.
 */
export declare function checkOutput(value: unknown, schema: ValueSchema | undefined, path: Path, limits: RuleLimits, issues: Collector): void;
/** Checks conditions against the input fields, counting them across every `check` call. */
export declare class ConditionChecker {
    #private;
    /** Valid input fields, or `undefined` when the schema could not be read (then references are not checked). */
    readonly fields: Map<string, FieldSchema> | undefined;
    readonly limits: RuleLimits;
    readonly issues: Collector;
    constructor(
    /** Valid input fields, or `undefined` when the schema could not be read (then references are not checked). */
    fields: Map<string, FieldSchema> | undefined, limits: RuleLimits, issues: Collector);
    check(value: unknown, path: Path, depth: number): void;
}
