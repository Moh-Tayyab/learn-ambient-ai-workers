import { z } from 'zod';
import {
  FixtureBankRowSchema,
  FixtureCalendarEntrySchema,
  FixtureDocumentSchema,
  FixtureMessageSchema,
} from './fixtures.ts';

export const LinkedMailSchema = FixtureMessageSchema.extend({ link: z.string().url() });
export const LinkedBankRowSchema = FixtureBankRowSchema.extend({ link: z.string().url() });
export const LinkedCalendarEntrySchema = FixtureCalendarEntrySchema.extend({ link: z.string().url() });
export const LinkedDocumentSchema = FixtureDocumentSchema.extend({ link: z.string().url() });

export const MailSearchResponseSchema = z.object({
  nowIso: z.string(),
  items: z.array(LinkedMailSchema),
});
export const BankTransactionsResponseSchema = z.object({
  nowIso: z.string(),
  items: z.array(LinkedBankRowSchema),
  latestBalanceMinor: z.number().int().nullable(),
});
export const CalendarListResponseSchema = z.object({
  nowIso: z.string(),
  items: z.array(LinkedCalendarEntrySchema),
  withheldPrivateCount: z.number().int().nonnegative(),
});
export const DocumentsReadResponseSchema = z.object({
  nowIso: z.string(),
  items: z.array(LinkedDocumentSchema),
});

export type LinkedMail = z.infer<typeof LinkedMailSchema>;
export type LinkedBankRow = z.infer<typeof LinkedBankRowSchema>;
export type LinkedCalendarEntry = z.infer<typeof LinkedCalendarEntrySchema>;
export type LinkedDocument = z.infer<typeof LinkedDocumentSchema>;
export type MailSearchResponse = z.infer<typeof MailSearchResponseSchema>;
export type BankTransactionsResponse = z.infer<typeof BankTransactionsResponseSchema>;
export type CalendarListResponse = z.infer<typeof CalendarListResponseSchema>;
export type DocumentsReadResponse = z.infer<typeof DocumentsReadResponseSchema>;
export type SourceLink = { sourceId: string; link: string; kind: 'mail' | 'bank' | 'calendar' | 'document' };

export const SOURCE_COLLECTION_KINDS = {
  mail_search: 'mail',
  bank_transactions: 'bank',
  calendar_list: 'calendar',
  documents_read: 'document',
} as const;
export type SourcesToolName = keyof typeof SOURCE_COLLECTION_KINDS;
