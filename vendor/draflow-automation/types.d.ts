import type { DefinitionRef, FieldType, Scalar } from './rules';
export interface Named {
    id: string;
    label: string;
}
export interface AutomationField extends Named {
    type: FieldType;
    required: boolean;
    /** Omit for an unrestricted scalar. An empty list permits no values. */
    choices?: readonly {
        value: Scalar;
        label: string;
    }[];
}
export type WorkflowRef = Pick<DefinitionRef, 'id' | 'revision'>;
export interface AutomationEvent extends Named {
    fields: readonly AutomationField[];
    /** Published Rule revisions the host permits with this event's input. */
    rules?: readonly DefinitionRef[];
}
export interface AutomationOperation extends Named {
    arguments: readonly AutomationField[];
    /** Published workflows the host permits for this operation. */
    workflows?: readonly WorkflowRef[];
}
export interface AutomationCatalog {
    events: readonly AutomationEvent[];
    operations: readonly AutomationOperation[];
}
export type ArgumentBinding = {
    value: Scalar;
} | {
    field: string;
};
export interface AutomationDefinition {
    schema: 'draflow.automation';
    schemaVersion: 1;
    id: string;
    revision: number;
    event: string;
    condition?: DefinitionRef;
    wait?: {
        afterMs: number;
        key: string;
        cancel?: {
            event: string;
            key: string;
            condition?: DefinitionRef;
        };
        recheck?: DefinitionRef;
    };
    operation: string;
    arguments: Record<string, ArgumentBinding>;
    workflow?: WorkflowRef;
}
/** Epoch milliseconds representable by the editor's Date and virtual clock. */
export declare const MAX_EPOCH_MS = 8640000000000000;
export declare function validTime(value: number): boolean;
export declare function wellFormed(value: string): boolean;
export declare function matchesType(value: unknown, type: FieldType): value is Scalar;
