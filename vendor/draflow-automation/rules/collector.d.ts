import { type DecisionIssue, type IssueCode, type IssueReason, type Path } from './issues.js';
/** Collects issues in the order they are found, keeping the first MAX_ISSUES. */
export declare class Collector {
    #private;
    readonly issues: DecisionIssue[];
    /** Records an issue; returns it unless the cap left it out. */
    add(code: IssueCode, reason: IssueReason, path?: Path | string, field?: string): DecisionIssue | undefined;
    /** Adds issues another check collected, marking them as found in guard rule `guard`. */
    adopt(issues: readonly DecisionIssue[], guard: number): void;
    /** Definition issues are the common case. */
    definition(reason: IssueReason, path?: Path, field?: string): DecisionIssue | undefined;
    /**
     * Issues found so far, including those past the cap. Callers compare counts to
     * tell whether a part was valid, so this must keep growing after the cap.
     */
    get count(): number;
}
/** Reports keys outside `allowed`, and members of `required` that are absent. */
export declare function checkKeys(value: Record<string, unknown>, allowed: readonly string[], required: readonly string[], path: Path, issues: Collector): void;
/** Definition, schema and output IDs: dotted, dashed names such as `due-change.approval-facts`. */
export declare const DOCUMENT_ID: RegExp;
/** Field and output property IDs: identifier-like, so they read the same in every host language. */
export declare const FIELD_ID: RegExp;
export declare function isRevision(value: unknown): value is number;
