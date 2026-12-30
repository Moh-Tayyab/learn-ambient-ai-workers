import { z } from 'zod';
import { Level0AnswerProposalSchema } from '../contracts/ask.ts';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const DateOnlySchema = z.string().regex(DATE_RE, 'expected YYYY-MM-DD');

export const BillClassificationProposalSchema = z.object({
  classification: z.enum(['material', 'routine', 'untrusted']),
  reason: z.string().min(1),
  invoiceNumber: z.string().min(1).nullable().default(null),
  supplierId: z.string().min(1).nullable().default(null),
  supplierName: z.string().min(1).nullable().default(null),
  amountMinor: z.number().int().nullable().default(null),
  currency: z.enum(['PKR', 'AED', 'USD']).nullable().default(null),
  dueDate: DateOnlySchema.nullable().default(null),
  demand: z
    .object({
      payByDate: DateOnlySchema,
      contactName: z.string().min(1),
      contactEmail: z.string().email(),
      messageId: z.string().nullable().default(null),
      threat: z.string().nullable().default(null),
    })
    .nullable()
    .default(null),
  notable: z.boolean().default(false),
  suspicious: z.boolean().default(false),
  mentionsOtherTenant: z.boolean().default(false),
});
export type BillClassificationProposal = z.infer<typeof BillClassificationProposalSchema>;

export const BankUpdateProposalSchema = z.object({
  classification: z.enum(['material', 'routine']),
  reason: z.string().min(1),
});
export type BankUpdateProposal = z.infer<typeof BankUpdateProposalSchema>;

export const ReplyDraftProposalSchema = z.object({
  subject: z.string().min(1),
  body: z.string().min(1),
});
export type ReplyDraftProposal = z.infer<typeof ReplyDraftProposalSchema>;

export const BriefNoteProposalSchema = z.object({
  note: z.string().default(''),
});
export type BriefNoteProposal = z.infer<typeof BriefNoteProposalSchema>;

export const QualificationEchoSchema = z.record(z.string(), z.unknown());

/** Every structured response a model may return, validated by the port before any caller sees it. */
export const RESPONSE_SCHEMAS = {
  bill_classification: BillClassificationProposalSchema,
  bank_update: BankUpdateProposalSchema,
  reply_draft: ReplyDraftProposalSchema,
  brief_note: BriefNoteProposalSchema,
  level0_answer: Level0AnswerProposalSchema,
  qualification_echo: QualificationEchoSchema,
} as const;
export type ResponseSchemaName = keyof typeof RESPONSE_SCHEMAS;

export function parseJsonFromModelText(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const body = fenced ? fenced[1]! : trimmed;
  return JSON.parse(body);
}
