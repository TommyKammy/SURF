import type { JsonObject, NodeType } from '../core';
/** What the host command node writes to `json.hostCommand` of the item it routes. */
export interface HostCommandResult {
    type: string;
    step: string;
    commandId: string;
    status: 'succeeded' | 'refused';
    /** The host's data for a command that succeeded. */
    data?: JsonObject;
    /** Why the host refused it, such as `stale_subject` or `forbidden`. */
    reason?: string;
    /** Whether the host answered from a result it had already stored. */
    replayed?: boolean;
}
/**
 * The host command node (ADR 0004 §2). It asks the host to run one business command on
 * an operation the host issued, and routes its one item by the host's final answer:
 * Succeeded or Refused. A temporary failure never reaches an output; the host retries the
 * same command. Only a durable host with a commands port can run it. Hosts register it
 * themselves; it is not in `standardNodes`.
 *
 * It cannot be pinned or reused by a partial run, and `onError: continue` is refused,
 * so no path reaches Succeeded without the host's answer.
 */
export declare const hostCommandNode: NodeType;
