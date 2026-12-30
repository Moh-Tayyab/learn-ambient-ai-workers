import { z } from 'zod';
import { DutyIdSchema, EvidenceLabelSchema, IsoDateTimeSchema, OrgIdSchema } from './common.ts';

export const ProviderIdSchema = z.enum(['workers-ai', 'ai-gateway']);
export type ProviderId = z.infer<typeof ProviderIdSchema>;

export const ModelRecordSchema = z.object({
  id: z.string().min(1),
  provider: ProviderIdSchema,
  modelId: z.string().min(1),
  version: z.string().min(1),
  inputPerMTokMicros: z.number().int().nonnegative(),
  outputPerMTokMicros: z.number().int().nonnegative(),
  currency: z.literal('USD'),
  capabilities: z.object({
    toolCalling: z.boolean(),
    structuredOutput: z.boolean(),
    contextWindow: z.number().int().positive(),
  }),
  evidence: EvidenceLabelSchema,
  checkedAt: IsoDateTimeSchema,
  sourceUrl: z.string().url(),
  notes: z.string().default(''),
});
export type ModelRecord = z.infer<typeof ModelRecordSchema>;

/** Customer policy is applied before capability and cost. */
export const ProviderPolicySchema = z.object({
  orgId: OrgIdSchema,
  prohibitedProviders: z.array(ProviderIdSchema).default([]),
  allowedProviders: z.array(ProviderIdSchema).nullable().default(null),
  allowedModels: z.array(z.string()).nullable().default(null),
  updatedAt: IsoDateTimeSchema,
  updatedBy: z.string(),
});
export type ProviderPolicy = z.infer<typeof ProviderPolicySchema>;

export const QualificationRecordSchema = z.object({
  id: z.string(),
  orgId: OrgIdSchema,
  provider: ProviderIdSchema,
  modelId: z.string(),
  dutyId: DutyIdSchema,
  suite: z.string(),
  runs: z.number().int().positive(),
  casesRun: z.number().int().nonnegative(),
  casesPassed: z.number().int().nonnegative(),
  safetyPassed: z.boolean(),
  passed: z.boolean(),
  evidence: EvidenceLabelSchema,
  recordedAt: IsoDateTimeSchema,
  costMicros: z.number().int().nonnegative().default(0),
  notes: z.string().default(''),
});
export type QualificationRecord = z.infer<typeof QualificationRecordSchema>;

export const ChatMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ModelCallRequestSchema = z.object({
  orgId: OrgIdSchema,
  dutyId: DutyIdSchema,
  taskId: z.string().optional(),
  purpose: z.enum(['brief', 'bills_classify', 'bills_draft', 'reply_draft', 'qualification', 'other']),
  messages: z.array(ChatMessageSchema).min(1),
  responseSchemaName: z.string().optional(),
  responseJsonSchema: z.record(z.string(), z.unknown()).optional(),
  maxOutputTokens: z.number().int().positive().max(16_000).default(1024),
  temperature: z.number().min(0).max(2).default(0.1),
  timeoutMs: z.number().int().positive().max(120_000).default(30_000),
  /** Only used by the checkpoint switch: chooses a specific qualified route instead of the default one. */
  routeProvider: ProviderIdSchema.optional(),
  routeModelId: z.string().optional(),
});
export type ModelCallRequest = z.infer<typeof ModelCallRequestSchema>;

export const ModelCallResultSchema = z.object({
  ok: z.boolean(),
  text: z.string().default(''),
  json: z.unknown().optional(),
  provider: ProviderIdSchema.optional(),
  modelId: z.string().optional(),
  requestId: z.string(),
  tokensIn: z.number().int().nonnegative().default(0),
  tokensOut: z.number().int().nonnegative().default(0),
  costMicros: z.number().int().nonnegative().default(0),
  latencyMs: z.number().int().nonnegative().default(0),
  error: z
    .object({
      code: z.enum(['no_route', 'unqualified', 'prohibited', 'budget_exceeded', 'stopped', 'schema_invalid', 'timeout', 'provider_error']),
      message: z.string(),
    })
    .optional(),
});
export type ModelCallResult = z.infer<typeof ModelCallResultSchema>;

export const OutboundRequestStatusSchema = z.enum(['pending', 'ok', 'error', 'timeout', 'refused']);
export type OutboundRequestStatus = z.infer<typeof OutboundRequestStatusSchema>;

export const OutboundRequestRowSchema = z.object({
  id: z.string(),
  orgId: OrgIdSchema,
  dutyId: DutyIdSchema,
  taskId: z.string().optional(),
  purpose: z.string(),
  provider: ProviderIdSchema,
  modelId: z.string(),
  requestHash: z.string(),
  payloadBytes: z.number().int().nonnegative(),
  status: OutboundRequestStatusSchema,
  startedAt: IsoDateTimeSchema,
  completedAt: IsoDateTimeSchema.optional(),
  tokensIn: z.number().int().nonnegative().optional(),
  tokensOut: z.number().int().nonnegative().optional(),
  costMicros: z.number().int().nonnegative().optional(),
  latencyMs: z.number().int().nonnegative().optional(),
  errorCode: z.string().optional(),
});
export type OutboundRequestRow = z.infer<typeof OutboundRequestRowSchema>;

export const RouteSchema = z.object({
  dutyId: DutyIdSchema,
  provider: ProviderIdSchema,
  modelId: z.string(),
  updatedAt: IsoDateTimeSchema,
  updatedBy: z.string(),
  reason: z.string(),
});
export type Route = z.infer<typeof RouteSchema>;

export const AdapterResponseSchema = z.object({
  text: z.string(),
  tokensIn: z.number().int().nonnegative().default(0),
  tokensOut: z.number().int().nonnegative().default(0),
  providerRequestId: z.string().optional(),
});
export type AdapterResponse = z.infer<typeof AdapterResponseSchema>;
