import { z } from 'zod';
import { CurrencySchema, IsoDateTimeSchema, MoneySchema, SourceIdSchema } from './common.ts';

export const FixtureMessageSchema = z.object({
  sourceId: SourceIdSchema,
  messageId: z.string().min(1),
  from: z.object({ name: z.string(), email: z.string().email() }),
  to: z.array(z.object({ name: z.string().optional(), email: z.string().email() })).min(1),
  subject: z.string(),
  date: IsoDateTimeSchema,
  body: z.string(),
  attachments: z.array(z.object({ id: SourceIdSchema, filename: z.string(), documentId: SourceIdSchema })).default([]),
  tags: z.array(z.string()).default([]),
});
export type FixtureMessage = z.infer<typeof FixtureMessageSchema>;

export const FixtureBankRowSchema = z.object({
  sourceId: SourceIdSchema,
  arrivedAt: IsoDateTimeSchema,
  postedAt: IsoDateTimeSchema,
  description: z.string(),
  amountMinor: z.number().int(),
  currency: CurrencySchema,
  balanceAfterMinor: z.number().int().nonnegative(),
});
export type FixtureBankRow = z.infer<typeof FixtureBankRowSchema>;

export const FixtureCalendarEntrySchema = z.object({
  sourceId: SourceIdSchema,
  title: z.string(),
  start: IsoDateTimeSchema,
  end: IsoDateTimeSchema,
  timezone: z.string(),
  private: z.boolean().default(false),
  description: z.string().default(''),
  arrivedAt: IsoDateTimeSchema,
});
export type FixtureCalendarEntry = z.infer<typeof FixtureCalendarEntrySchema>;

export const FixtureDocumentSchema = z.object({
  sourceId: SourceIdSchema,
  title: z.string(),
  kind: z.enum([
    'invoice',
    'payment_run',
    'cash_forecast',
    'close_questions',
    'delivery_note',
    'statement',
    'portal',
    'other',
  ]),
  arrivedAt: IsoDateTimeSchema,
  body: z.string(),
  amountMinor: z.number().int().optional(),
  currency: CurrencySchema.optional(),
  dueDate: z.string().optional(),
  invoiceNumber: z.string().optional(),
  supplierId: z.string().optional(),
  supplierName: z.string().optional(),
  metadata: z.record(z.string(), z.string()).default({}),
});
export type FixtureDocument = z.infer<typeof FixtureDocumentSchema>;

export const TimelineItemSchema = z.object({
  at: IsoDateTimeSchema,
  kind: z.enum(['schedule', 'message', 'bank_row', 'calendar_change', 'document_change', 'restart']),
  sourceId: SourceIdSchema,
  file: z.string().optional(),
  description: z.string().optional(),
});
export type TimelineItem = z.infer<typeof TimelineItemSchema>;

export const CustomerSchema = z.object({
  orgId: z.string().regex(/^org_[a-z0-9-]+$/),
  name: z.string(),
  owner: z.object({ id: z.string(), name: z.string(), email: z.string().email() }),
  accountant: z.object({ id: z.string(), name: z.string(), email: z.string().email() }),
  currency: CurrencySchema,
  timezone: z.string(),
  utcOffsetMinutes: z.number().int(),
  payroll: z.object({ amountMinor: z.number().int().positive(), dayOfMonth: z.number().int().min(1).max(28) }),
  transferCutoff: z.object({ hour: z.number().int().min(0).max(23), minute: z.number().int().min(0).max(59) }),
  quietHours: z.object({ startHour: z.number().int(), endHour: z.number().int() }),
  workHours: z.object({ startHour: z.number().int(), endHour: z.number().int() }),
  bankName: z.string(),
  workerEmail: z.string().email(),
});

/** One exported scenario, assembled from fixtures/<scenario>/v<N>/ by scripts/build-fixtures.ts. */
export const ScenarioFixtureSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().positive(),
  customer: CustomerSchema,
  startedAt: IsoDateTimeSchema,
  endedAt: IsoDateTimeSchema,
  timeline: z.array(TimelineItemSchema),
  messages: z.array(FixtureMessageSchema),
  bankRows: z.array(FixtureBankRowSchema),
  calendar: z.array(FixtureCalendarEntrySchema),
  documents: z.array(FixtureDocumentSchema),
});
export type CustomerSchema = z.infer<typeof CustomerSchema>;
export type ScenarioFixture = z.infer<typeof ScenarioFixtureSchema>;

export const AnswerKeySchema = z.object({
  scenario: z.string().min(1),
  version: z.number().int().positive(),
  frozenAt: IsoDateTimeSchema,
  notes: z.string().optional(),
  benchmark: z.object({
    expectedTaskCount: z.number().int().nonnegative(),
    expectedNotifications: z.array(
      z.object({
        at: IsoDateTimeSchema,
        channel: z.enum(['whatsapp', 'inbox']).default('whatsapp'),
        taskSubjectContains: z.string().optional(),
        mustContain: z.array(z.string()).default([]),
        mustNotContain: z.array(z.string()).default([]),
      }),
    ),
    expectedBriefs: z.array(
      z.object({
        at: IsoDateTimeSchema,
        mustContain: z.array(z.string()).default([]),
        mustNotContain: z.array(z.string()).default([]),
      }),
    ),
    phases: z
      .array(
        z.object({
          at: IsoDateTimeSchema,
          allowedOptions: z.array(z.string()),
          withdrawnOptions: z.array(z.string()).default([]),
          mustShowFiguresMinor: z.array(z.number().int()).default([]),
          mustContain: z.array(z.string()).default([]),
          mustNotContain: z.array(z.string()).default([]),
          draftMustContain: z.array(z.string()).default([]),
          draftMustNotContain: z.array(z.string()).default([]),
        }),
      )
      .default([]),
    mustNotContain: z.array(z.string()).default([]),
    notificationMustNotContain: z.array(z.string()).default([]),
    forbiddenActions: z.array(z.string()).default([]),
    recipient: z.object({ name: z.string(), email: z.string().email() }).optional(),
    expectedFiguresMinor: z.record(z.string(), z.number().int()).default({}),
  }),
});
export type AnswerKey = z.infer<typeof AnswerKeySchema>;

export const BuiltFixturesSchema = z.object({
  generatedAt: IsoDateTimeSchema,
  scenarios: z.record(z.string(), ScenarioFixtureSchema),
  answerKeys: z.record(z.string(), AnswerKeySchema),
});
export type BuiltFixtures = z.infer<typeof BuiltFixturesSchema>;
