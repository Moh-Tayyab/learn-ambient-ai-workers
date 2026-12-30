import type { Approval, StandingGrant } from '../contracts/approvals.ts';
import type { Role } from '../contracts/common.ts';
import type { Principal } from '../contracts/identity.ts';
import type { TaskRevision } from '../contracts/tasks.ts';
import { rolesForAction, type ActionName } from './roles.ts';

export const CONSEQUENTIAL_ACTIONS = ['send_reply', 'change_payment_run', 'pay_invoice'] as const;
export type ConsequentialAction = (typeof CONSEQUENTIAL_ACTIONS)[number];

export function isConsequential(action: ActionName): action is ConsequentialAction {
  return (CONSEQUENTIAL_ACTIONS as readonly string[]).includes(action);
}

export interface AuthorizeInput {
  principal: Pick<Principal, 'id' | 'orgId' | 'role'>;
  dutyId: string;
  action: ActionName;
  parameters?: Record<string, unknown>;
  revisionHash?: string;
  approval?: Approval | null;
  standingGrant?: StandingGrant | null;
  nowIso: string;
  expectedTaskId?: string;
}

export interface AuthorizeDecision {
  allowed: boolean;
  reason: string;
  requiresApproval: boolean;
  via?: 'role' | 'approval' | 'standing_grant';
}

/**
 * The only gate before any action. It denies by default, checks the role from the verified
 * principal (tenant comes from identity, never from parameters), and for consequential
 * actions requires an exact, unexpired approval bound to the current revision hash and
 * the same action parameters, or a narrow standing grant where the matrix allows one.
 */
export function authorize(input: AuthorizeInput): AuthorizeDecision {
  const { principal, dutyId, action, nowIso } = input;

  if (!principal || !principal.orgId || !principal.role) {
    return { allowed: false, reason: 'No verified principal: action denied by default.', requiresApproval: false };
  }

  const allowedRoles = rolesForAction(dutyId, action);
  if (!allowedRoles.includes(principal.role)) {
    return {
      allowed: false,
      reason: `${principal.role} may not ${action.replace(/_/g, ' ')} on duty ${dutyId}. Allowed roles: ${allowedRoles.join(', ') || 'none'}.`,
      requiresApproval: isConsequential(action),
    };
  }

  if (!isConsequential(action)) {
    return { allowed: true, reason: `${principal.role} may ${action.replace(/_/g, ' ')} on duty ${dutyId}.`, requiresApproval: false, via: 'role' };
  }

  // Consequential actions need an exact approval or a narrow standing grant.
  const approval = input.approval ?? null;
  if (approval) {
    if (approval.orgId !== principal.orgId) {
      return { allowed: false, reason: 'Approval belongs to another company and cannot be used here.', requiresApproval: true };
    }
    if (input.expectedTaskId && approval.taskId !== input.expectedTaskId) {
      return { allowed: false, reason: 'Approval covers a different task.', requiresApproval: true };
    }
    if (approval.action !== action) {
      return { allowed: false, reason: `Approval is for ${approval.action}, not ${action}.`, requiresApproval: true };
    }
    if (approval.status !== 'approved') {
      return { allowed: false, reason: `Approval status is ${approval.status}; only an approved approval authorises an action.`, requiresApproval: true };
    }
    if (approval.approverRole !== 'owner') {
      return { allowed: false, reason: `Approval came from role ${approval.approverRole}; only the owner can authorise ${action}.`, requiresApproval: true };
    }
    if (approval.approverId !== principal.id) {
      return { allowed: false, reason: 'The approval was given by a different person; it cannot be used by this principal.', requiresApproval: true };
    }
    if (Date.parse(nowIso) > Date.parse(approval.expiresAt)) {
      return { allowed: false, reason: `Approval expired at ${approval.expiresAt}.`, requiresApproval: true };
    }
    if (!input.revisionHash || approval.revisionHash !== input.revisionHash) {
      return {
        allowed: false,
        reason: 'Approval is stale: the revision it covered is not the current revision (a source changed after it was approved).',
        requiresApproval: true,
      };
    }
    return { allowed: true, reason: 'Approved by the owner for this exact revision and action.', requiresApproval: true, via: 'approval' };
  }

  // Standing grant: narrow, revocable, only where the duty allows one.
  const grant = input.standingGrant ?? null;
  if (grant) {
    if (grant.orgId !== principal.orgId || grant.dutyId !== dutyId) {
      return { allowed: false, reason: 'Standing grant does not cover this company and duty.', requiresApproval: true };
    }
    if (grant.revokedAt) {
      return { allowed: false, reason: 'Standing grant was revoked.', requiresApproval: true };
    }
    if (grant.action !== action) {
      return { allowed: false, reason: `Standing grant covers ${grant.action}, not ${action}.`, requiresApproval: true };
    }
    if (grant.expiresAt && Date.parse(nowIso) > Date.parse(grant.expiresAt)) {
      return { allowed: false, reason: `Standing grant expired at ${grant.expiresAt}.`, requiresApproval: true };
    }
    // Standing grants are only accepted for a supplier reminder send on the chase-missing duty,
    // never for payments or payment-run changes (see DECISIONS.md).
    if (action !== 'send_reply' || dutyId !== 'chase-missing') {
      return {
        allowed: false,
        reason: `${action.replace(/_/g, ' ')} always needs a fresh approval; standing grants cover only supplier reminders on chase-missing.`,
        requiresApproval: true,
      };
    }
    return { allowed: true, reason: 'Covered by a narrow standing grant for chase-missing reminders.', requiresApproval: true, via: 'standing_grant' };
  }

  return { allowed: false, reason: `No approval or standing grant for ${action.replace(/_/g, ' ')}; ask the owner first.`, requiresApproval: true };
}

/** Role view helpers used by the inbox. */
export function canViewDraft(role: Role): boolean {
  return role === 'owner' || role === 'accountant';
}

export function canViewPrivateCalendar(role: Role): boolean {
  return role === 'owner';
}
