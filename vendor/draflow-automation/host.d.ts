import type { AutomationParent } from './causality.js';
import { type AutomationOccurrence, type AutomationPreparation, type AutomationSchedule, type AutomationSource } from './schedule.js';
type Awaitable<T> = T | Promise<T>;
export interface AutomationKey {
    organization: string;
    project: string;
    automationId: string;
    eventId: string;
}
type Terminal = Extract<AutomationPreparation, {
    status: 'skipped';
} | {
    reason: 'cycle';
}>;
type Rejection = Exclude<AutomationPreparation, Terminal | {
    status: 'scheduled';
}>;
type Decision = Terminal & {
    operationId: string;
    revision: number;
};
export type AutomationRecord = {
    occurrence: AutomationOccurrence;
} & ({
    decision: Decision;
} | {
    schedule: AutomationSchedule;
    runId: string | null;
    settled: boolean;
});
export type AutomationDelivery = Rejection | Decision | {
    schedule: AutomationSchedule;
    operationId: string;
    runId: string | null;
};
export interface AutomationHostPorts {
    organization: string;
    project: string;
    /** Restrict the routes this host implements. Checked only for a new event. */
    supports(source: AutomationSource): boolean;
    read(key: AutomationKey): Awaitable<AutomationRecord | undefined>;
    /** Under one lock, return the existing winner or persist the candidate and its audit.
     * Rejections may be logged but must not consume the key. Only these may return undefined. */
    commit(key: AutomationKey, candidate: AutomationRecord | {
        rejection: Rejection;
        revision: number;
    }): Awaitable<AutomationRecord | undefined>;
    /** Accept idempotently under schedule.plan.operationId, including after a lost response. */
    accept(schedule: AutomationSchedule): Awaitable<string>;
    /** Bind the run ID once. On replay return the existing binding and current durable cancellation state. */
    attach(key: AutomationKey, operationId: string, runId: string): Awaitable<{
        runId: string;
        canceled: boolean;
    }>;
    /** Idempotent even when a previous cancellation succeeded but its response was lost. */
    cancel(runId: string): Awaitable<void>;
}
/** Bind one trusted host scope. Store the publication and the event together before dispatch. */
export declare function createAutomationHostAdapter(ports: AutomationHostPorts): {
    deliver: (source: AutomationSource, event: AutomationOccurrence, parent?: AutomationParent) => Promise<AutomationDelivery>;
};
export {};
