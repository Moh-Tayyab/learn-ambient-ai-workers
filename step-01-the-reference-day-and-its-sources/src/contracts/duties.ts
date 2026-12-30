import { z } from 'zod';
import { DutyIdSchema, IsoDateTimeSchema, OrgIdSchema, SourceIdSchema } from './common.ts';

export const DutyStatusSchema = z.enum(['draft', 'active', 'paused', 'cancelled']);
export type DutyStatus = z.infer<typeof DutyStatusSchema>;

export const QuietHoursSchema = z.object({
  startHour: z.number().int().min(0).max(23),
  endHour: z.number().int().min(0).max(23),
  timezone: z.string(),
  urgentOnly: z.boolean().default(true),
});

export const DutyScopeSchema = z.object({
  sources: z.array(z.enum(['mail', 'bank', 'calendar', 'documents'])).min(1),
  description: z.string().min(1),
});

export const DutyScheduleSchema = z.object({
  kind: z.enum(['daily', 'weekly', 'event', 'event_and_daily']),
  time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  workingDaysOnly: z.boolean().default(true),
  timezone: z.string(),
});

export const ApprovalRuleSchema = z.object({
  action: z.string().min(1),
  requiresApproval: z.boolean(),
  approverRoles: z.array(z.enum(['owner', 'accountant'])).default(['owner']),
});

export const MaturitySchema = z.object({
  level: z.number().int().min(0).max(5),
  evidence: z.string().default(''),
  next: z.string().default(''),
});

/** Immutable version of a duty's definition. */
export const DutyVersionSchema = z.object({
  dutyId: DutyIdSchema,
  orgId: OrgIdSchema,
  version: z.number().int().positive(),
  name: z.string().min(1),
  description: z.string().min(1),
  ownerId: z.string().min(1),
  scope: DutyScopeSchema,
  schedule: DutyScheduleSchema,
  events: z.array(z.string()).default([]),
  quietHours: QuietHoursSchema,
  approvalRules: z.array(ApprovalRuleSchema),
  stopConditions: z.array(z.string()).min(1),
  targetLevel: z.number().int().min(0).max(5),
  maturity: MaturitySchema,
  plainLanguage: z.string().min(1),
  createdAt: IsoDateTimeSchema,
  activatedAt: IsoDateTimeSchema.optional(),
  activatedBy: z.string().optional(),
});
export type DutyVersion = z.infer<typeof DutyVersionSchema>;

/** Current pointer for a duty plus its lifecycle status. */
export const DutySchema = z.object({
  id: DutyIdSchema,
  orgId: OrgIdSchema,
  name: z.string(),
  status: DutyStatusSchema,
  currentVersion: z.number().int().positive(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  pausedAt: IsoDateTimeSchema.optional(),
  cancelledAt: IsoDateTimeSchema.optional(),
});
export type Duty = z.infer<typeof DutySchema>;

export const DutyAuditSchema = z.object({
  id: z.string(),
  orgId: OrgIdSchema,
  dutyId: DutyIdSchema,
  at: IsoDateTimeSchema,
  actorId: z.string(),
  action: z.enum(['created', 'updated', 'narrowed', 'paused', 'resumed', 'cancelled', 'activated']),
  fromVersion: z.number().int().optional(),
  toVersion: z.number().int().optional(),
  note: z.string().optional(),
});
export type DutyAudit = z.infer<typeof DutyAuditSchema>;

export type SourceKind = z.infer<typeof DutyScopeSchema>['sources'][number];
export type SourceId = z.infer<typeof SourceIdSchema>;
