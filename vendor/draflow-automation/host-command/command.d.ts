/**
 * The host business command contract between Draflow and a host that owns business
 * records (docs/adr/0004-modes-commands-lifecycle.md §2). Draflow asks the host to run a
 * command on an operation the host issued; the host decides who runs it, checks it and
 * commits it. A command ID is fixed by the operation and the workflow step, never by a
 * run, so a resend from any run is the same command.
 */
import type { JsonObject } from '../core';
/** Node type of the host command node in workflow JSON. */
export declare const HOST_COMMAND_NODE_TYPE = "draflow.hostCommand";
/** `kind` of the host-handled wait a host command node suspends on. */
export declare const HOST_COMMAND_WAIT_KIND = "command";
/** Longest ID, command type or step the contract accepts, in UTF-16 code units. */
export declare const MAX_HOST_COMMAND_ID_LENGTH = 256;
/** Largest command input, as UTF-8 JSON. */
export declare const MAX_HOST_COMMAND_INPUT_BYTES = 4096;
/** Longest refusal reason Draflow keeps, in UTF-16 code units. */
export declare const MAX_HOST_COMMAND_REASON_LENGTH = 500;
/**
 * What a host command node asks the host to wait on: the `request` of its
 * `{ mode: 'host', kind: 'command' }` suspension, with its input already evaluated.
 */
export interface HostCommandWaitRequest {
    /** A command type the host registered, such as `apply` or `close`. */
    type: string;
    /** Names this command within the workflow. Part of the command ID. */
    step: string;
    /** Issued by the host when the business request was made. */
    operationId: string;
    input: JsonObject;
}
/** What Draflow sends to `HostCommandPort.execute`. */
export interface HostCommand {
    type: string;
    /** Derived by Draflow from the organization, operation, type and step. */
    commandId: string;
    operationId: string;
    input: JsonObject;
}
/**
 * A host's answer to a command. `succeeded` and `refused` are final and stored by the
 * host under the command ID; a resend returns the same answer. `retryable` is a
 * temporary failure: Draflow sends the same command again later.
 */
export type HostCommandOutcome = {
    status: 'succeeded';
    data: JsonObject;
    replayed: boolean;
} | {
    status: 'refused';
    reason: string;
} | {
    status: 'retryable';
};
/**
 * The host side of business commands. The port is bound to one organization, and the
 * host decides who runs each command (ADR 0004 §2): Draflow never names an actor.
 * Throwing means the outcome is unknown, which Draflow settles with the same command ID.
 */
export interface HostCommandPort {
    execute(command: HostCommand, signal: AbortSignal): Promise<HostCommandOutcome>;
    /** The stored outcome of a command, or `unknown` when the host has none. */
    result(ref: {
        type: string;
        commandId: string;
    }, signal: AbortSignal): Promise<HostCommandOutcome | {
        status: 'unknown';
    }>;
}
export type ParsedHostCommandWaitRequest = {
    ok: true;
    request: HostCommandWaitRequest;
} | {
    ok: false;
    reason: string;
};
/** A final outcome as Draflow keeps it: `retryable` is never stored. */
export type SettledHostCommandOutcome = Exclude<HostCommandOutcome, {
    status: 'retryable';
}>;
/** Whether `value` is an ID, type or step the contract accepts: a non-empty, bounded string. */
export declare function isHostCommandId(value: unknown): value is string;
/**
 * Checks the `request` of a host command wait: a plain object with exactly `type`,
 * `step`, `operationId` and `input`, read without running getters. The input must be a
 * plain JSON object of at most `MAX_HOST_COMMAND_INPUT_BYTES`. Returns a copy.
 */
export declare function parseHostCommandWaitRequest(value: unknown): ParsedHostCommandWaitRequest;
/**
 * Reads a host's answer to `execute` or `result`. Returns undefined for anything that is
 * not a well-formed outcome, which Draflow treats as an unknown outcome. A refusal
 * reason is cut to `MAX_HOST_COMMAND_REASON_LENGTH`.
 */
export declare function parseHostCommandOutcome(value: unknown): HostCommandOutcome | {
    status: 'unknown';
} | undefined;
