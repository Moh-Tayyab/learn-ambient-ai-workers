import { z } from 'zod';
import {
  CurrencySchema,
  DutyIdSchema,
  IsoDateTimeSchema,
  OrgIdSchema,
  SourceIdSchema,
} from './common.ts';

export const TaskStatusSchema = z.enum([
  'running',
  'waiting_for_approval',
  'waiting',
  'done',
  'blocked',
  'paused',
  'cancelled',
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const OptionFiguresSchema = z.object({
  currency: CurrencySchema,
  /** Balance at the moment the option was computed (latest bank feed row). */
  balanceBeforeMinor: z.number().int().nullable(),
  /** Projected balance at the start of the candidate payment date, before the payment. */
  balanceBeforePaymentMinor: z.number().int().nullable(),
  /** Projected balance immediately after the candidate payment. */
  balanceAfterMinor: z.number().int().nullable(),
  /** Projected balance on payroll day before payroll itself is paid; must be >= payrollDueMinor. */
  balanceOnPaydayMinor: z.number().int().nullable(),
  payrollDueMinor: z.number().int().nonnegative(),
  payrollCovered: z.boolean().nullable(),
  expectedInflowsMinor: z.number().int().default(0),
  dependsOnForecast: z.boolean().default(false),
  computedAt: IsoDateTimeSchema,
});
export type OptionFigures = z.infer<typeof OptionFiguresSchema>;

export const OptionKindSchema = z.enum([
  'pay_invoice',
  'request_terms',
  'request_defer',
  'send_reply',
  'change_payment_run',
  'no_action',
]);

export const OptionSchema = z.object({
  id: z.string().min(1),
  kind: OptionKindSchema,
  label: z.string().min(1),
  summary: z.string().min(1),
  parameters: z.object({
    invoiceId: z.string().optional(),
    invoiceNumber: z.string().optional(),
    amountMinor: z.number().int().optional(),
    payDate: z.string().optional(),
    recipient: z.object({ name: z.string(), email: z.string().email() }).optional(),
    subject: z.string().optional(),
    draftId: z.string().optional(),
    removeFromRun: z.boolean().optional(),
  }),
  figures: OptionFiguresSchema,
  verified: z.boolean(),
  reasons: z.array(z.string()).default([]),
  sourceIds: z.array(SourceIdSchema).min(1),
  draftId: z.string().optional(),
});
export type Option = z.infer<typeof OptionSchema>;

export const DraftSchema = z.object({
  id: z.string().min(1),
  orgId: OrgIdSchema,
  taskId: z.string().min(1),
  revision: z.number().int().positive(),
  recipient: z.object({ name: z.string(), email: z.string().email() }),
  subject: z.string(),
  body: z.string(),
  status: z.enum(['draft', 'approved', 'sent', 'discarded']),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type Draft = z.infer<typeof DraftSchema>;

export const RejectedOptionSchema = z.object({
  optionId: z.string(),
  label: z.string(),
  reason: z.string(),
  figures: OptionFiguresSchema.optional(),
});
export type RejectedOption = z.infer<typeof RejectedOptionSchema>;

export const TaskRevisionSchema = z.object({
  orgId: OrgIdSchema,
  taskId: z.string(),
  revision: z.number().int().positive(),
  createdAt: IsoDateTimeSchema,
  triggerSourceId: SourceIdSchema,
  headline: z.string(),
  ownerMessage: z.string(),
  options: z.array(OptionSchema),
  withdrawnOptions: z.array(RejectedOptionSchema).default([]),
  rejectedOptions: z.array(RejectedOptionSchema).default([]),
  drafts: z.array(DraftSchema).default([]),
  flags: z.array(z.string()).default([]),
  sourceIds: z.array(SourceIdSchema).default([]),
  revisionHash: z.string(),
  provider: z.string().optional(),
  modelId: z.string().optional(),
});
export type TaskRevision = z.infer<typeof TaskRevisionSchema>;

export const TaskSchema = z.object({
  id: z.string(),
  orgId: OrgIdSchema,
  dutyId: DutyIdSchema,
  dutyVersion: z.number().int().positive(),
  title: z.string(),
  status: TaskStatusSchema,
  revision: z.number().int().positive(),
  latestRevisionHash: z.string(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  triggerSourceId: SourceIdSchema,
  invoiceId: z.string().optional(),
  invoiceNumber: z.string().optional(),
  summary: z.string(),
  flags: z.array(z.string()).default([]),
  nextDecision: z.string().optional(),
  assignedRole: z.enum(['owner', 'accountant']).default('owner'),
});
export type Task = z.infer<typeof TaskSchema>;

export const NotificationSchema = z.object({
  id: z.string(),
  orgId: OrgIdSchema,
  taskId: z.string(),
  at: IsoDateTimeSchema,
  channel: z.enum(['whatsapp', 'push', 'email']),
  recipientUserId: z.string(),
  headline: z.string(),
  body: z.string(),
  dedupeKey: z.string(),
  sourceIds: z.array(SourceIdSchema).default([]),
});
export type Notification = z.infer<typeof NotificationSchema>;

export const BriefSchema = z.object({
  id: z.string(),
  orgId: OrgIdSchema,
  at: IsoDateTimeSchema,
  kind: z.enum(['morning_brief', 'weekly_summary']),
  body: z.string(),
  sourceIds: z.array(SourceIdSchema).default([]),
  deliveredToInbox: z.literal(true),
  notification: z.literal(false),
});
export type Brief = z.infer<typeof BriefSchema>;

export const DecisionRecordSchema = z.object({
  orgId: OrgIdSchema,
  taskId: z.string(),
  revision: z.number().int(),
  at: IsoDateTimeSchema,
  decision: z.enum(['approved', 'rejected', 'edited', 'paused', 'withdrawn']),
  actorId: z.string(),
  optionId: z.string().optional(),
  draftId: z.string().optional(),
  note: z.string().optional(),
  reviewMs: z.number().int().nonnegative().optional(),
});
export type DecisionRecord = z.infer<typeof DecisionRecordSchema>;
