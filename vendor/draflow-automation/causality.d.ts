import { type HostCommand } from './host-command';
import type { AutomationDefinition } from './types.js';
/** A trusted event from the host's outbox. A new entry into a state gets a new eventId. */
export interface AutomationCause {
    organization: string;
    project: string;
    eventId: string;
    /** Explicitly null for an independent event. Never infer a root from a missing parent. */
    parentRunId: string | null;
}
/** Persist alongside the accepted run. path holds automation IDs, not condition Rule IDs. */
export interface AutomationTrace extends AutomationCause {
    rootEventId: string;
    /** The pinned revision of the automation at the end of path. */
    revision: number;
    path: readonly string[];
}
export interface AutomationParent {
    runId: string;
    trace: AutomationTrace;
}
export type AutomationPlan = {
    operationId: string;
    /** Compare this under the operation's unique key before enqueueing, including on replay. */
    fingerprint: string;
    trace: AutomationTrace;
} & ({
    status: 'stopped';
    reason: 'cycle';
} | {
    status: 'start';
    operation: string;
    input: HostCommand['input'];
});
export declare function extendTrace(cause: AutomationCause, id: string, revision: number, parent?: AutomationParent): AutomationTrace;
/** Skips and scheduled operations compete for the same event identity, across revisions. */
export declare function operationKey(trace: AutomationTrace): Promise<string>;
/**
 * Plan one operation per event and pinned automation. The host supplies an authorized
 * publication, resolved input and the *committed* parent, never a client-provided trace.
 * Persist both outcomes, including the attempted edge on a cycle. An independent event
 * starts its own path; sibling deliveries never mutate their parent's path.
 */
export declare function planAutomationRun(cause: AutomationCause, definition: Pick<AutomationDefinition, 'id' | 'revision' | 'operation'>, input: HostCommand['input'], parent?: AutomationParent): Promise<AutomationPlan>;
