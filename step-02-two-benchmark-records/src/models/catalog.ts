import { z } from 'zod';
import { ModelRecordSchema, type ModelRecord, type ProviderId } from '../contracts/models.ts';

const CHECKED_AT = '2026-12-22T00:00:00+05:00';
const GEMINI_CHECKED_AT = '2026-12-30T00:00:00+05:00';
const CLOUDFLARE_PRICING = 'https://developers.cloudflare.com/workers-ai/platform/pricing/';
const OPENAI_PRICING = 'https://platform.openai.com/docs/pricing';
const GEMINI_PRICING = 'https://ai.google.dev/gemini-api/docs/pricing';

/**
 * The provider catalog. Prices are list prices in micros of USD per million tokens,
 * checked against the live pages on 2026-12-22. Check them again before you rely on them;
 * the catalog is data, not a contract with the provider.
 */
export const MODEL_CATALOG: ModelRecord[] = z.array(ModelRecordSchema).parse([
  {
    id: 'workers-ai:@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    provider: 'workers-ai',
    modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    version: 'fp8-fast',
    inputPerMTokMicros: 293_000,
    outputPerMTokMicros: 2_253_000,
    currency: 'USD',
    capabilities: { toolCalling: true, structuredOutput: true, contextWindow: 24_000 },
    evidence: 'documented',
    checkedAt: CHECKED_AT,
    sourceUrl: CLOUDFLARE_PRICING,
    notes: 'Model page checked 2026-12-22: function calling yes, 24,000 token context.',
  },
  {
    id: 'workers-ai:@cf/meta/llama-3.1-8b-instruct-fp8-fast',
    provider: 'workers-ai',
    modelId: '@cf/meta/llama-3.1-8b-instruct-fp8-fast',
    version: 'fp8-fast',
    inputPerMTokMicros: 45_000,
    outputPerMTokMicros: 384_000,
    currency: 'USD',
    capabilities: { toolCalling: true, structuredOutput: true, contextWindow: 32_000 },
    evidence: 'documented',
    checkedAt: CHECKED_AT,
    sourceUrl: CLOUDFLARE_PRICING,
    notes: 'Cheapest Workers AI text model in the 2026-12-22 price table.',
  },
  {
    id: 'workers-ai:@cf/openai/gpt-oss-120b',
    provider: 'workers-ai',
    modelId: '@cf/openai/gpt-oss-120b',
    version: 'current',
    inputPerMTokMicros: 350_000,
    outputPerMTokMicros: 750_000,
    currency: 'USD',
    capabilities: { toolCalling: true, structuredOutput: true, contextWindow: 128_000 },
    evidence: 'documented',
    checkedAt: CHECKED_AT,
    sourceUrl: CLOUDFLARE_PRICING,
    notes: 'Stronger open model on Workers AI; context window is a documented claim to re-check.',
  },
  {
    id: 'ai-gateway:openai/gpt-4.1-mini',
    provider: 'ai-gateway',
    modelId: 'openai/gpt-4.1-mini',
    version: 'gpt-4.1-mini',
    inputPerMTokMicros: 400_000,
    outputPerMTokMicros: 1_600_000,
    currency: 'USD',
    capabilities: { toolCalling: true, structuredOutput: true, contextWindow: 1_000_000 },
    evidence: 'documented',
    checkedAt: CHECKED_AT,
    sourceUrl: OPENAI_PRICING,
    notes: 'Standard tier price from the OpenAI pricing page, 2026-12-22. Reached through AI Gateway; the gateway holds the credential.',
  },
  {
    id: 'ai-gateway:openai/gpt-4o-mini',
    provider: 'ai-gateway',
    modelId: 'openai/gpt-4o-mini',
    version: 'gpt-4o-mini',
    inputPerMTokMicros: 150_000,
    outputPerMTokMicros: 600_000,
    currency: 'USD',
    capabilities: { toolCalling: true, structuredOutput: true, contextWindow: 128_000 },
    evidence: 'documented',
    checkedAt: CHECKED_AT,
    sourceUrl: OPENAI_PRICING,
    notes: 'Standard tier price from the OpenAI pricing page, 2026-12-22.',
  },
  {
    id: 'ai-gateway:google-ai-studio/gemini-2.5-flash',
    provider: 'ai-gateway',
    modelId: 'google-ai-studio/gemini-2.5-flash',
    version: 'gemini-2.5-flash',
    inputPerMTokMicros: 300_000,
    outputPerMTokMicros: 2_500_000,
    currency: 'USD',
    capabilities: { toolCalling: true, structuredOutput: true, contextWindow: 1_000_000 },
    evidence: 'documented',
    checkedAt: GEMINI_CHECKED_AT,
    sourceUrl: GEMINI_PRICING,
    notes: 'Reached via Cloudflare AI Gateway /compat/chat/completions using BYOK Google AI Studio key. Re-check live pricing before billing reliance.',
  },
  {
    id: 'ai-gateway:google-ai-studio/gemini-2.5-flash-lite',
    provider: 'ai-gateway',
    modelId: 'google-ai-studio/gemini-2.5-flash-lite',
    version: 'gemini-2.5-flash-lite',
    inputPerMTokMicros: 100_000,
    outputPerMTokMicros: 400_000,
    currency: 'USD',
    capabilities: { toolCalling: true, structuredOutput: true, contextWindow: 1_000_000 },
    evidence: 'documented',
    checkedAt: GEMINI_CHECKED_AT,
    sourceUrl: GEMINI_PRICING,
    notes: 'Lower-cost Gemini option via Cloudflare AI Gateway /compat/chat/completions using BYOK Google AI Studio key. Re-check live pricing before billing reliance.',
  },
] satisfies ModelRecord[]);

export function findModel(provider: ProviderId, modelId: string): ModelRecord | undefined {
  return MODEL_CATALOG.find((m) => m.provider === provider && m.modelId === modelId);
}

export function modelByCatalogId(id: string): ModelRecord | undefined {
  return MODEL_CATALOG.find((m) => m.id === id);
}

/** Blended cost used only to order equally qualified candidates (70% input, 30% output). */
export function blendedCostMicros(model: ModelRecord): number {
  return Math.round(model.inputPerMTokMicros * 0.7 + model.outputPerMTokMicros * 0.3);
}

export function estimateCostMicros(model: ModelRecord, tokensIn: number, tokensOut: number): number {
  return (
    Math.ceil((tokensIn * model.inputPerMTokMicros) / 1_000_000) +
    Math.ceil((tokensOut * model.outputPerMTokMicros) / 1_000_000)
  );
}

export function estimateTokensForText(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export const DEFAULT_ROUTE_BY_DUTY: Record<string, { provider: ProviderId; modelId: string }> = {
  'morning-brief': { provider: 'workers-ai', modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' },
  'watch-bills': { provider: 'workers-ai', modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' },
  'chase-missing': { provider: 'workers-ai', modelId: '@cf/meta/llama-3.1-8b-instruct-fp8-fast' },
  'keep-close-moving': { provider: 'workers-ai', modelId: '@cf/meta/llama-3.1-8b-instruct-fp8-fast' },
};
