import { z } from 'zod';
import { IsoDateTimeSchema, OrgIdSchema, RoleSchema } from './common.ts';

export const PrincipalSchema = z.object({
  id: z.string(),
  orgId: OrgIdSchema,
  name: z.string(),
  email: z.string().email(),
  role: RoleSchema,
  tokenHash: z.string(),
  revokedAt: IsoDateTimeSchema.optional(),
});
export type Principal = z.infer<typeof PrincipalSchema>;

/**
 * Browser session for a verified principal. Only the SHA-256 hash of the opaque session
 * cookie and CSRF token are stored; the plaintext token exists only in the HttpOnly cookie.
 */
export const AuthSessionSchema = z.object({
  id: z.string().min(1),
  orgId: OrgIdSchema,
  principalId: z.string().min(1),
  tokenHash: z.string().min(1),
  csrfTokenHash: z.string().min(1),
  createdAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema,
  revokedAt: IsoDateTimeSchema.optional(),
});
export type AuthSession = z.infer<typeof AuthSessionSchema>;

/**
 * Failed sign-in counter for one key (client IP or IP+email pair). Keys are stored as
 * SHA-256 hashes only; raw IPs and emails never enter this table.
 */
export const LoginAttemptSchema = z.object({
  keyHash: z.string().min(1),
  attempts: z.number().int().nonnegative(),
  windowStart: IsoDateTimeSchema,
  lockedUntil: IsoDateTimeSchema.optional(),
  updatedAt: IsoDateTimeSchema,
});
export type LoginAttempt = z.infer<typeof LoginAttemptSchema>;

export const SpendLimitsSchema = z.object({
  perTaskMicros: z.number().int().positive(),
  perDutyPerDayMicros: z.number().int().positive(),
  perOrgPerMonthMicros: z.number().int().positive(),
});
export type SpendLimits = z.infer<typeof SpendLimitsSchema>;

export const WorkerIdentitySchema = z.object({
  orgId: OrgIdSchema,
  principalId: z.string(),
  email: z.string().email(),
  displayName: z.string(),
  accountablePersonId: z.string(),
  signature: z.string(),
  keyRefs: z.array(z.object({ service: z.string(), vaultRef: z.string() })).default([]),
  spendLimits: SpendLimitsSchema,
  createdAt: IsoDateTimeSchema,
});
export type WorkerIdentity = z.infer<typeof WorkerIdentitySchema>;

export const SpendEntrySchema = z.object({
  id: z.string(),
  orgId: OrgIdSchema,
  at: IsoDateTimeSchema,
  dutyId: z.string(),
  taskId: z.string().optional(),
  provider: z.string(),
  modelId: z.string(),
  requestId: z.string(),
  costMicros: z.number().int().nonnegative(),
});
export type SpendEntry = z.infer<typeof SpendEntrySchema>;

export const ActivityRecordSchema = z.object({
  id: z.string(),
  orgId: OrgIdSchema,
  at: IsoDateTimeSchema,
  actorId: z.string(),
  kind: z.enum([
    'model_request',
    'notification_sent',
    'brief_created',
    'task_created',
    'task_updated',
    'approval_created',
    'action_executed',
    'action_blocked',
    'source_read',
    'duty_changed',
    'memory_changed',
    'connector_disconnected',
  ]),
  summary: z.string(),
  taskId: z.string().optional(),
  details: z.record(z.string(), z.unknown()).default({}),
});
export type ActivityRecord = z.infer<typeof ActivityRecordSchema>;

export const StopKindSchema = z.enum(['revoked_connector', 'spending_cap', 'removed_approver', 'owner_stop']);
export type StopKind = z.infer<typeof StopKindSchema>;

export const StopRecordSchema = z.object({
  id: z.string(),
  orgId: OrgIdSchema,
  kind: StopKindSchema,
  target: z.string().optional(),
  dutyId: z.string().optional(),
  reason: z.string(),
  active: z.boolean(),
  createdAt: IsoDateTimeSchema,
  createdBy: z.string(),
});
export type StopRecord = z.infer<typeof StopRecordSchema>;

export const MemoryRuleSchema = z.object({
  id: z.string(),
  orgId: OrgIdSchema,
  text: z.string().min(1),
  scope: z.object({
    type: z.enum(['invoice', 'supplier', 'duty', 'org']),
    target: z.string().optional(),
  }),
  provenance: z.object({
    source: z.enum(['owner_confirmation', 'owner_message']),
    confirmedBy: z.string(),
    at: IsoDateTimeSchema,
    note: z.string().optional(),
  }),
  expiresAt: IsoDateTimeSchema.optional(),
  active: z.boolean().default(true),
  deletedAt: IsoDateTimeSchema.optional(),
});
export type MemoryRule = z.infer<typeof MemoryRuleSchema>;
