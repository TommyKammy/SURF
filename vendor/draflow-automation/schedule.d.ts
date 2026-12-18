import { type ResolvedRuleDefinition, type Scalar, type TraceEntry } from './rules';
import type { AutomationCheck } from './validation.js';
import { type AutomationCause, type AutomationParent, type AutomationPlan, type AutomationTrace } from './causality.js';
import { type AutomationCatalog, type AutomationDefinition } from './types.js';
/** Trusted host snapshot, including the exact Rule revisions authorized for this definition. */
export interface AutomationSource {
    definition: AutomationDefinition;
    catalog: AutomationCatalog;
    rules: readonly ResolvedRuleDefinition[];
}
export interface AutomationOccurrence extends AutomationCause {
    event: string;
    occurredAt: number;
    fields: Record<string, Scalar>;
}
export interface AutomationState {
    /** Event that began the CURRENT entry, even if the subject key was reused. */
    entryId: string;
    fields: Record<string, Scalar>;
}
export interface AutomationCancellation extends AutomationState {
    event: string;
}
export interface AutomationSchedule extends AutomationSource {
    plan: Extract<AutomationPlan, {
        status: 'start';
    }>;
    occurredAt: number;
    dueAt: number;
    subject: string | null;
}
type Evidence = {
    conditions: TraceEntry[];
};
type Stop = {
    status: 'stopped';
    reason: 'invalid_input' | 'invalid_rule' | 'invalid_definition' | 'invalid_deadline';
};
type DeadlineDecision = Evidence & (Stop | {
    status: 'skipped';
    reason: 'entry_changed' | 'subject_changed' | 'recheck_failed' | 'missing_state';
} | {
    status: 'waiting' | 'ready';
});
type CancellationDecision = Evidence & (Stop | {
    status: 'canceled';
} | {
    status: 'ignored';
    reason: 'different_event' | 'different_entry' | 'different_subject' | 'cancel_condition_failed';
});
export type AutomationDecision = DeadlineDecision | CancellationDecision;
export type AutomationPreparation = Evidence & (Stop | {
    status: 'stopped';
    reason: 'cycle';
    plan: Extract<AutomationPlan, {
        status: 'stopped';
    }>;
} | {
    status: 'skipped';
    reason: 'condition_failed';
    trace: AutomationTrace;
    operationId: string;
} | {
    status: 'scheduled';
    schedule: AutomationSchedule;
});
/** Validate a snapshot without running a Rule or deciding whether this is the same entry. */
export declare function validState(schedule: AutomationSchedule, current: AutomationState): boolean;
/** Validate every pinned Rule against its own event before publication or scheduling.
 * The host remains responsible for authenticating the digest of each immutable document. */
export declare function checkAutomationSource(source: AutomationSource): AutomationCheck;
/** Freeze event-time arguments and the publication before any asynchronous work. */
export declare function prepareAutomation(source: AutomationSource, occurrence: AutomationOccurrence, parent?: AutomationParent): Promise<AutomationPreparation>;
/** Route by the original operation in the host's tenant. Never cancel by subject alone. */
export declare function checkCancellation(schedule: AutomationSchedule, signal: AutomationCancellation): CancellationDecision;
/** Call inside the same host transaction as cancellation, authorization and business commit. */
export declare function checkDeadline(schedule: AutomationSchedule, now: number, current: AutomationState | null): DeadlineDecision;
export {};
