import { z } from 'zod';
import { DutyIdSchema, IsoDateTimeSchema, OrgIdSchema, SourceIdSchema } from './common.ts';

export const SourceEventKindSchema = z.enum(['mail', 'bank', 'calendar', 'document', 'schedule', 'restart', 'owner_reply']);
export type SourceEventKind = z.infer<typeof SourceEventKindSchema>;

/**
 * An inbound event after tenant context has been attached by the trusted trigger layer.
 * `sourceId` is the stable ID used for dedupe before any model call.
 */
export const InboundEventSchema = z.object({
  id: z.string().min(1),
  orgId: OrgIdSchema,
  kind: SourceEventKindSchema,
  sourceId: SourceIdSchema,
  arrivedAt: IsoDateTimeSchema,
  dutyHint: DutyIdSchema.optional(),
  summary: z.string().optional(),
});
export type InboundEvent = z.infer<typeof InboundEventSchema>;

export const EventOutcomeSchema = z.enum([
  'processed',
  'routine',
  'duplicate',
  'ignored',
  'paused',
  'stopped',
  'failed',
]);
export type EventOutcome = z.infer<typeof EventOutcomeSchema>;

export const EventKeyRecordSchema = z.object({
  orgId: OrgIdSchema,
  dutyId: DutyIdSchema,
  sourceEventId: SourceIdSchema,
  receivedAt: IsoDateTimeSchema,
  kind: SourceEventKindSchema,
  outcome: EventOutcomeSchema,
  taskId: z.string().optional(),
  detail: z.string().optional(),
});
export type EventKeyRecord = z.infer<typeof EventKeyRecordSchema>;

export const WakeupRecordSchema = z.object({
  orgId: OrgIdSchema,
  dutyId: DutyIdSchema,
  scheduledFor: IsoDateTimeSchema,
  processedAt: IsoDateTimeSchema,
  catchUp: z.boolean().default(false),
});
export type WakeupRecord = z.infer<typeof WakeupRecordSchema>;
