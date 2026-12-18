import { type Scalar } from './rules';
import { type AutomationCatalog, type AutomationField } from './types.js';
export interface AutomationIssue {
    /** JSON Pointer into the candidate, including for absent properties. */
    path: string;
    reason: 'required' | 'invalid_type' | 'invalid_value' | 'unknown_property' | 'unknown_event' | 'unknown_operation' | 'unknown_field' | 'unknown_argument' | 'unknown_rule' | 'unknown_workflow' | 'invalid_rule' | 'incompatible_rule_input' | 'optional_field' | 'choice_mismatch' | 'invalid_binding' | 'command_too_large';
}
export interface AutomationCheck {
    ok: boolean;
    issues: AutomationIssue[];
}
/** Walk only the fixed document shape. Never evaluate expressions, invoke getters or resolve "latest". */
export declare function checkAutomation(catalog: AutomationCatalog, choices: ReadonlyMap<AutomationField, ReadonlySet<Scalar>>, candidate: unknown): AutomationCheck;
/** The field picker follows the same optionality, scalar and choice rules as publication. */
export declare function compatibleFields(fields: readonly AutomationField[], argument: AutomationField): AutomationField[];
