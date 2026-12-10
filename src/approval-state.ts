import { planTransition, type StateDefinition } from '@draflow/rules/state';
import { HttpError } from './http.js';

export const decisions = ['approve', 'reject', 'return'] as const;
export type Decision = typeof decisions[number];
export type ApprovalEvent = Decision | 'resubmit' | 'cancel';
export type RequestState = 'manager' | 'owner' | 'returned' | 'approved' | 'rejected' | 'cancelled';

const definition: StateDefinition = {
  schema: 'draflow.state',
  schemaVersion: 1,
  semanticsVersion: 'flat/1',
  id: 'surf-catalog-approval',
  revision: 1,
  initial: 'manager',
  states: [
    { id: 'manager' }, { id: 'owner' }, { id: 'returned' },
    { id: 'approved', terminal: true }, { id: 'rejected', terminal: true }, { id: 'cancelled', terminal: true },
  ],
  transitions: [
    { from: 'manager', event: 'approve', to: 'owner' },
    { from: 'owner', event: 'approve', to: 'approved' },
    { from: 'manager', event: 'return', to: 'returned' },
    { from: 'owner', event: 'return', to: 'returned' },
    { from: 'manager', event: 'reject', to: 'rejected' },
    { from: 'owner', event: 'reject', to: 'rejected' },
    { from: 'manager', event: 'cancel', to: 'cancelled' },
    { from: 'owner', event: 'cancel', to: 'cancelled' },
    { from: 'returned', event: 'cancel', to: 'cancelled' },
    { from: 'returned', event: 'resubmit', to: 'manager' },
  ],
};

async function digest(value: StateDefinition) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2,'0')).join('');
}

// Surface Draflow's planning result to the host; authorization and persistence stay at the D1 boundary.
export function approvalInitial(revision: number) {
  if (revision !== definition.revision) {
    throw new HttpError(503, 'WORKFLOW_UNAVAILABLE', '申請の承認定義を利用できません。');
  }
  return 'manager' as const;
}

export async function approvalTransition(revision: number, state: RequestState, version: number, action: ApprovalEvent) {
  approvalInitial(revision);
  const plan = planTransition(
    { definition, contentDigest: await digest(definition), guards: [] },
    { state, recordVersion: version },
    { type: action },
    { trace: 'none' },
  );
  if (plan.status === 'invalid') {
    throw new HttpError(503, 'WORKFLOW_UNAVAILABLE', '申請の承認定義を利用できません。');
  }
  return plan.status === 'planned' ? plan : null;
}
