import { z } from 'zod';
import { IsoDateTimeSchema, OrgIdSchema } from './common.ts';
import {
  LinkedBankRowSchema,
  LinkedCalendarEntrySchema,
  LinkedDocumentSchema,
  LinkedMailSchema,
} from './sources.ts';

/** Budget fixed before a level-0 run starts; recorded with the run. */
export const AskBudgetSchema = z.object({
  maxTurns: z.number().int().positive(),
  maxSeconds: z.number().int().positive(),
  maxCostMicros: z.number().int().nonnegative(),
});
export type AskBudget = z.infer<typeof AskBudgetSchema>;

export const DEFAULT_ASK_BUDGET: AskBudget = {
  maxTurns: 1,
  maxSeconds: 10,
  maxCostMicros: 100_000,
};

/** What the model proposes for a level-0 answer. Code validates amounts, dates and citations. */
export const Level0AnswerProposalSchema = z.object({
  answer: z.string().min(1).max(5000),
  sourceIds: z.array(z.string().min(1)).min(1).max(30),
});
export type Level0AnswerProposal = z.infer<typeof Level0AnswerProposalSchema>;

export const AskCitationSchema = z.object({
  sourceId: z.string().min(1),
  kind: z.enum(['mail', 'bank', 'calendar', 'document']),
  link: z.string().url(),
});
export type AskCitation = z.infer<typeof AskCitationSchema>;

export const AskSnapshotSchema = z.object({
  nowIso: IsoDateTimeSchema,
  mail: z.array(LinkedMailSchema),
  bank: z.array(LinkedBankRowSchema),
  latestBalanceMinor: z.number().int().nullable(),
  calendar: z.array(LinkedCalendarEntrySchema),
  withheldPrivateCount: z.number().int().nonnegative(),
  documents: z.array(LinkedDocumentSchema),
});
export type AskSnapshot = z.infer<typeof AskSnapshotSchema>;

export const AskUsageSchema = z.object({
  turns: z.number().int().nonnegative(),
  elapsedMs: z.number().int().nonnegative(),
  costMicros: z.number().int().nonnegative(),
  tokensIn: z.number().int().nonnegative(),
  tokensOut: z.number().int().nonnegative(),
});

export const AskRunResultSchema = z.object({
  ok: z.boolean(),
  status: z.enum(['answered', 'refused', 'invalid_citation', 'invalid_figure', 'invalid_date', 'budget_exceeded', 'error']),
  orgId: OrgIdSchema,
  question: z.string(),
  at: IsoDateTimeSchema,
  answer: z.string().default(''),
  citations: z.array(AskCitationSchema).default([]),
  budget: AskBudgetSchema,
  usage: AskUsageSchema,
  provider: z.string().optional(),
  modelId: z.string().optional(),
  error: z.string().optional(),
});
export type AskRunResult = z.infer<typeof AskRunResultSchema>;
