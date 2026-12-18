import type { JsonObject, TraceEntry } from './rules';
import { type WorkflowRef } from './types.js';
import { type AutomationCancellation, type AutomationOccurrence, type AutomationSource, type AutomationState } from './schedule.js';
export type TrialChange = {
    at: number;
    kind: 'state';
    current: AutomationState | null;
} | {
    at: number;
    kind: 'cancel';
    signal: AutomationCancellation;
};
export interface AutomationTrial {
    source: AutomationSource;
    sample: Pick<AutomationOccurrence, 'event' | 'eventId' | 'fields' | 'occurredAt'>;
    /** Inclusive virtual clock. Repeating a request never resumes another trial. */
    until: number;
    changes: readonly TrialChange[];
    mock?: {
        operation: string;
        workflow?: WorkflowRef;
        result: 'succeeded' | 'failed';
        data?: JsonObject;
    };
}
export interface TrialStep {
    at: number;
    stage: 'event' | 'wait' | 'state' | 'cancel' | 'deadline' | 'operation';
    outcome: string;
    reason?: string;
    conditions?: TraceEntry[];
}
export interface TrialResult {
    mode: 'trial';
    status: 'waiting' | 'skipped' | 'stopped' | 'simulated';
    path: TrialStep[];
    reason?: string;
    /** First rejected location in the request, as a JSON Pointer. Never includes the value. */
    issue?: {
        path: string;
        reason: string;
    };
    dueAt?: number;
    planned?: {
        at: number;
        operation: string;
        input: JsonObject;
    };
    response?: JsonObject;
}
/**
 * ADR 0007. Only a JSON tree enters the interpreter. No worker, port, timer,
 * command receipt, production scope or mutable session is available here.
 */
export declare function runAutomationTrial(request: AutomationTrial): Promise<TrialResult>;
