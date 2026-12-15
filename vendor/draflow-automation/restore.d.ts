import type { AutomationDefinition } from './types.js';
/** The host supplies immutable publications of one automation, oldest first. */
export declare function restoreAutomationDraft(published: readonly AutomationDefinition[], revision: number, draft: Pick<AutomationDefinition, 'id' | 'revision'>): AutomationDefinition;
