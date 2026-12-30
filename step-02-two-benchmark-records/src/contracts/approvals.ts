import { z } from 'zod';
import { DutyIdSchema, IsoDateTimeSchema, OrgIdSchema, RoleSchema } from './common.ts';

export const ActionKindSchema = z.enum(['send_reply', 'change_payment_run', 'pay_invoice']);
export type ActionKind = z.infer<typeof ActionKindSchema>;

export const ApprovalSchema = z.object({
  id: z.string(),
  orgId: OrgIdSchema,
  taskId: z.string(),
  revision: z.number().int().positive(),
  revisionHash: z.string(),
  action: ActionKindSchema,
  parameters: z.record(z.string(), z.unknown()),
  parametersHash: z.string(),
  actionKey: z.string(),
  optionId: z.string().optional(),
  draftId: z.string().optional(),
  requestedBy: z.string(),
  approverId: z.string(),
  approverRole: RoleSchema,
  status: z.enum(['pending', 'approved', 'rejected', 'executed', 'stale', 'expired', 'blocked', 'unknown']),
  expiresAt: IsoDateTimeSchema,
  createdAt: IsoDateTimeSchema,
  decidedAt: IsoDateTimeSchema.optional(),
  executedAt: IsoDateTimeSchema.optional(),
  reason: z.string().optional(),
});
export type Approval = z.infer<typeof ApprovalSchema>;

export const ApprovalDecisionSchema = z.object({
  approvalId: z.string(),
  decision: z.enum(['approve', 'reject']),
  note: z.string().optional(),
});
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const StandingGrantSchema = z.object({
  id: z.string(),
  orgId: OrgIdSchema,
  dutyId: DutyIdSchema,
  action: ActionKindSchema,
  scopeDescription: z.string(),
  maxAmountMinor: z.number().int().nonnegative().optional(),
  grantedBy: z.string(),
  grantedAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema.optional(),
  revokedAt: IsoDateTimeSchema.optional(),
});
export type StandingGrant = z.infer<typeof StandingGrantSchema>;

export const ReceiptSchema = z.object({
  id: z.string(),
  orgId: OrgIdSchema,
  actionKey: z.string(),
  taskId: z.string(),
  action: ActionKindSchema,
  status: z.enum(['executed', 'failed']),
  revisionHash: z.string(),
  result: z.record(z.string(), z.unknown()),
  executedAt: IsoDateTimeSchema,
});
export type Receipt = z.infer<typeof ReceiptSchema>;

export const ActionKeyRecordSchema = z.object({
  orgId: OrgIdSchema,
  actionKey: z.string(),
  taskId: z.string(),
  parametersHash: z.string(),
  status: z.enum(['reserved', 'executed', 'failed', 'unknown']),
  receiptId: z.string().optional(),
  createdAt: IsoDateTimeSchema,
});
export type ActionKeyRecord = z.infer<typeof ActionKeyRecordSchema>;
