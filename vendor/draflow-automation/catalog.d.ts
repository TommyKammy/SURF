import { type AutomationCheck } from './validation.js';
import { type AutomationCatalog } from './types.js';
/** Register trusted host metadata. Each registration captures a new, independent permission set. */
export declare function createAutomationCatalog(input: AutomationCatalog): AutomationCatalog & {
    check: (candidate: unknown) => AutomationCheck;
};
