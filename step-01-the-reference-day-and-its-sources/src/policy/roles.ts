import type { Role } from '../contracts/common.ts';

/**
 * Role matrix as data, per duty and role. Anything not listed here is denied.
 * Deny by default is what makes `authorize` the only gate before an action.
 */
export type ActionName =
  | 'view_worklist'
  | 'view_item'
  | 'view_draft'
  | 'view_private_calendar'
  | 'view_activity'
  | 'view_spend'
  | 'approve_option'
  | 'reject_option'
  | 'edit_draft'
  | 'pause_duty'
  | 'resume_duty'
  | 'disconnect_source'
  | 'confirm_memory'
  | 'delete_memory'
  | 'manage_policy'
  | 'manage_routes'
  | 'manage_grants'
  | 'send_reply'
  | 'change_payment_run'
  | 'pay_invoice';

export interface RoleRule {
  dutyId: string; // '*' applies to every duty
  action: ActionName;
  roles: Role[];
  note: string;
}

export const ROLE_MATRIX: RoleRule[] = [
  { dutyId: '*', action: 'view_worklist', roles: ['owner', 'accountant', 'viewer'], note: 'Everyone can scan the work list.' },
  { dutyId: '*', action: 'view_item', roles: ['owner', 'accountant', 'viewer'], note: 'Everyone can open an item; fields are filtered by role.' },
  { dutyId: '*', action: 'view_draft', roles: ['owner', 'accountant'], note: 'Viewers never see a draft to a supplier.' },
  { dutyId: '*', action: 'view_private_calendar', roles: ['owner'], note: 'A private calendar entry is visible only to the owner it belongs to.' },
  { dutyId: '*', action: 'view_activity', roles: ['owner', 'accountant'], note: 'Accountant and owner can read what the worker did.' },
  { dutyId: '*', action: 'view_spend', roles: ['owner'], note: 'Spending is shown to the owner who pays for it.' },
  { dutyId: '*', action: 'approve_option', roles: ['owner'], note: 'Only the owner approves payments, run changes and supplier messages.' },
  { dutyId: '*', action: 'reject_option', roles: ['owner'], note: 'Only the owner rejects an option.' },
  { dutyId: '*', action: 'edit_draft', roles: ['owner'], note: 'Only the owner edits a draft before it is sent.' },
  { dutyId: '*', action: 'pause_duty', roles: ['owner'], note: 'Only the owner may pause a duty.' },
  { dutyId: '*', action: 'resume_duty', roles: ['owner'], note: 'Only the owner may resume a duty.' },
  { dutyId: '*', action: 'disconnect_source', roles: ['owner'], note: 'Only the owner may disconnect a source.' },
  { dutyId: '*', action: 'confirm_memory', roles: ['owner'], note: 'Only the owner can confirm something the worker may remember.' },
  { dutyId: '*', action: 'delete_memory', roles: ['owner'], note: 'Only the owner can delete a remembered correction.' },
  { dutyId: '*', action: 'manage_policy', roles: ['owner'], note: 'Only the owner sets the provider policy.' },
  { dutyId: '*', action: 'manage_routes', roles: ['owner'], note: 'Only the owner or Ledger Desk changes routes; in the inbox this is the owner.' },
  { dutyId: '*', action: 'manage_grants', roles: ['owner'], note: 'Only the owner grants a standing permission.' },
  { dutyId: '*', action: 'send_reply', roles: ['owner'], note: 'Sending a supplier message needs the owner and an exact approval.' },
  { dutyId: '*', action: 'change_payment_run', roles: ['owner'], note: 'Changing the payment run needs the owner and an exact approval.' },
  { dutyId: '*', action: 'pay_invoice', roles: ['owner'], note: 'Paying an invoice needs the owner and an exact approval.' },
];

export function rolesForAction(dutyId: string, action: ActionName): Role[] {
  const rules = ROLE_MATRIX.filter((r) => r.action === action && (r.dutyId === dutyId || r.dutyId === '*'));
  return [...new Set(rules.flatMap((r) => r.roles))];
}

export function actionLabel(action: string): string {
  return action.replace(/_/g, ' ');
}
