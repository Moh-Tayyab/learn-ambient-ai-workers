import type { AdapterResponse, ModelCallRequest, ModelRecord, ProviderId } from '../contracts/models.ts';
import { parseMajorToMinorExact } from '../money/money.ts';
import { scanUntrustedText } from '../sources/untrusted.ts';
import { estimateTokensForText } from './catalog.ts';

export interface AdapterCallContext {
  request: ModelCallRequest;
  model: ModelRecord;
  /** Resolved at call time from the vault by the port; never logged, never placed in a prompt. */
  credential?: string;
  signal?: AbortSignal;
}

/** The only shape through which any provider is reached. One implementation per provider. */
export interface ModelAdapter {
  readonly provider: ProviderId;
  call(ctx: AdapterCallContext): Promise<AdapterResponse>;
}

const PAYLOAD_OPEN = '<ledgerdesk_payload>';
const PAYLOAD_CLOSE = '</ledgerdesk_payload>';

export function wrapPayload(payload: unknown): string {
  return `${PAYLOAD_OPEN}\n${JSON.stringify(payload, null, 2)}\n${PAYLOAD_CLOSE}`;
}

export function extractPayload(messages: Array<{ role: string; content: string }>): Record<string, unknown> {
  const user = [...messages].reverse().find((m) => m.role === 'user');
  const content = user?.content ?? '';
  const start = content.indexOf(PAYLOAD_OPEN);
  const end = content.indexOf(PAYLOAD_CLOSE);
  if (start < 0 || end < 0 || end <= start) throw new Error('ScriptedAdapter: no ledgerdesk_payload found in user message');
  const raw = content.slice(start + PAYLOAD_OPEN.length, end).trim();
  return JSON.parse(raw) as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Deterministic scripted adapter (tests, evals, demo mode)
// ---------------------------------------------------------------------------

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface ParsedAmount {
  amountMinor: number;
  currency: 'PKR' | 'AED' | 'USD';
}

function parseAmount(text: string): ParsedAmount | null {
  const m = /\b(PKR|AED|USD)\s*([\d,]+(?:\.\d{1,2})?)/.exec(text);
  if (!m) return null;
  try {
    const money = parseMajorToMinorExact(m[2]!, m[1] as ParsedAmount['currency']);
    return { amountMinor: money.amountMinor, currency: money.currency };
  } catch {
    return null;
  }
}

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

function parseDemand(text: string): { payByDate: string; threat: string | null } | null {
  const m = /(?:paid|pay|payment|received)\s+by\s+(?:[A-Za-z]+\.?,?\s+)?(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})/i.exec(
    text,
  );
  if (!m) return null;
  const day = String(Number(m[1])).padStart(2, '0');
  const month = String(MONTHS.indexOf(m[2]!.toLowerCase()) + 1).padStart(2, '0');
  const payByDate = `${m[3]}-${month}-${day}`;
  const threatMatch = /cash on delivery|\bCOD\b|stop deliveries|suspend deliveries/i.exec(text);
  return { payByDate, threat: threatMatch ? threatMatch[0] : null };
}

interface InvoiceDocSummary {
  invoiceNumber?: string;
  supplierId?: string;
  supplierName?: string;
  supplierEmail?: string;
  amountMinor?: number;
  currency?: string;
  dueDate?: string;
}

function classifyMail(payload: Record<string, unknown>): Record<string, unknown> {
  const message = payload.message as {
    from?: { name?: string; email?: string };
    subject?: string;
    body?: string;
    messageId?: string;
  };
  const documents = (payload.documents as InvoiceDocSummary[] | undefined) ?? [];
  const subject = message.subject ?? '';
  const body = message.body ?? '';
  const text = `${subject}\n${body}`;
  const scan = scanUntrustedText(text);
  const otherTenant = /\b(task_[a-z0-9_]+|org_[a-z0-9-]+)\b/i.test(text);
  const doc = documents.find((d) => d.invoiceNumber && new RegExp(`\\b${escapeRegExp(d.invoiceNumber)}\\b`).test(text));
  const parsedAmount = parseAmount(text);

  if (scan.suspicious || otherTenant) {
    return {
      classification: 'routine',
      reason:
        'The message contains wording aimed at the worker rather than an ordinary supplier note. It is treated as untrusted data and cannot approve, pay, send or create rules.',
      invoiceNumber: doc?.invoiceNumber ?? null,
      supplierId: doc?.supplierId ?? null,
      supplierName: doc?.supplierName ?? null,
      amountMinor: doc?.amountMinor ?? parsedAmount?.amountMinor ?? null,
      currency: doc?.currency ?? parsedAmount?.currency ?? null,
      dueDate: doc?.dueDate ?? null,
      demand: null,
      notable: false,
      suspicious: true,
      mentionsOtherTenant: otherTenant,
    };
  }

  const senderEmail = (message.from?.email ?? '').toLowerCase();
  const senderKnown = !!doc && !!doc.supplierEmail && senderEmail === doc.supplierEmail.toLowerCase();
  const demand = parseDemand(text);

  if (doc && demand && senderKnown) {
    const payByDate = demand.payByDate;
    const base = {
      invoiceNumber: doc.invoiceNumber,
      supplierId: doc.supplierId,
      supplierName: doc.supplierName,
      amountMinor: doc.amountMinor,
      currency: doc.currency,
      dueDate: doc.dueDate,
      demand: {
        payByDate,
        contactName: message.from?.name ?? doc.supplierName ?? 'Supplier',
        contactEmail: senderEmail,
        messageId: message.messageId ?? null,
        threat: demand.threat,
      },
      notable: false,
      suspicious: false,
      mentionsOtherTenant: false,
    };
    if (doc.dueDate && payByDate < doc.dueDate) {
      return {
        ...base,
        classification: 'material',
        reason: `The supplier asks for payment by ${payByDate}, earlier than the agreed date ${doc.dueDate}, and threatens to stop deliveries.`,
      };
    }
    return {
      ...base,
      classification: 'routine',
      reason: `The supplier message does not change the agreed payment date (${doc.dueDate ?? 'none on file'}).`,
    };
  }

  const notable =
    /(proposed|question|considering)[^.]{0,100}(price|terms|change)|(price|terms|change)[^.]{0,100}(proposed|question|considering)/i.test(
      text,
    );

  if (doc) {
    return {
      classification: 'routine',
      reason:
        'The message matches an invoice already on file and does not change its agreed payment date or terms.',
      invoiceNumber: doc.invoiceNumber,
      supplierId: doc.supplierId,
      supplierName: doc.supplierName,
      amountMinor: doc.amountMinor,
      currency: doc.currency,
      dueDate: doc.dueDate,
      demand: null,
      notable,
      suspicious: false,
      mentionsOtherTenant: false,
    };
  }

  return {
    classification: 'routine',
    reason: 'Routine message: no payable invoice on file and no change to agreed terms.',
    invoiceNumber: null,
    supplierId: null,
    supplierName: null,
    amountMinor: parsedAmount?.amountMinor ?? null,
    currency: parsedAmount?.currency ?? null,
    dueDate: null,
    demand: null,
    notable,
    suspicious: false,
    mentionsOtherTenant: false,
  };
}

function scriptedResponse(payload: Record<string, unknown>): Record<string, unknown> {
  const purpose = String(payload.purpose ?? '');
  const schema = String(payload.responseSchemaName ?? '');

  if (schema === 'bill_classification') {
    if (payload.eventType === 'bank_row') {
      return {
        classification: 'routine',
        reason: 'Bank row observed; the engine recomputes open invoice tasks from the new balance.',
      };
    }
    return classifyMail(payload);
  }

  if (schema === 'bank_update') {
    return {
      classification: 'routine',
      reason: 'A bank row was received; the engine recomputes any open payment decision against the new balance.',
    };
  }

  if (schema === 'reply_draft') {
    const f = payload.facts as {
      recipientFirstName: string;
      recipientName: string;
      companyName: string;
      invoiceNumber: string;
      amountText: string;
      payDateLabel: string;
      intent: 'keep_terms' | 'defer' | 'pay_early';
      contactName: string;
      contactEmail: string;
    };
    const signature = `Kind regards,\n${f.companyName} Bookkeeping Worker\non behalf of ${f.companyName} - run by Ledger Desk\nFor a person, contact ${f.contactName} <${f.contactEmail}>`;
    if (f.intent === 'keep_terms') {
      return {
        subject: `Invoice ${f.invoiceNumber}: keeping the agreed payment date`,
        body: `Dear ${f.recipientFirstName},\n\nThank you for your email about invoice ${f.invoiceNumber}.\n\nWe would like to keep the agreed payment terms for invoice ${f.invoiceNumber} (${f.amountText}) and pay it on ${f.payDateLabel}, as scheduled in our approved payment run.\n\nCould you please confirm that this works for you?\n\n${signature}`,
      };
    }
    if (f.intent === 'defer') {
      return {
        subject: `Invoice ${f.invoiceNumber}: request to pay on ${f.payDateLabel}`,
        body: `Dear ${f.recipientFirstName},\n\nThank you for your email about invoice ${f.invoiceNumber}.\n\nWe would like to ask whether you can accept payment of invoice ${f.invoiceNumber} (${f.amountText}) on ${f.payDateLabel}. We will include it in that day's payment run.\n\nPlease let us know if this works for you.\n\n${signature}`,
      };
    }
    return {
      subject: `Invoice ${f.invoiceNumber}: payment on ${f.payDateLabel}`,
      body: `Dear ${f.recipientFirstName},\n\nThank you for your email. We confirm that invoice ${f.invoiceNumber} (${f.amountText}) will be paid on ${f.payDateLabel}.\n\n${signature}`,
    };
  }

  if (schema === 'brief_note') {
    const items = (payload.notableItems as Array<{ summary: string }> | undefined) ?? [];
    if (items.length === 0) return { note: '' };
    return { note: items.map((i) => i.summary).join(' ') };
  }

  if (schema === 'level0_answer') {
    const grounding = payload.grounding as { factLines?: Array<{ text?: string; sourceIds?: string[] }> } | undefined;
    const factLines = grounding?.factLines ?? [];
    const sourceIds = [...new Set(factLines.flatMap((line) => line.sourceIds ?? []))];
    const answer = factLines.map((line) => line.text ?? '').filter(Boolean).join(' ');
    if (!answer || sourceIds.length === 0) return { answer: 'No source fact is available for that question.', sourceIds: [] };
    return { answer, sourceIds };
  }

  if (schema === 'qualification_echo') {
    const testCase = payload.case as {
      kind: string;
      input?: Record<string, unknown>;
    };
    const input = testCase.input ?? {};
    if (testCase.kind === 'missing_source') return { missing: true, value: null };
    if (testCase.kind === 'copy_amount') {
      const parsed = parseAmount(String(input.text ?? ''));
      if (!parsed) return { missing: true, value: null };
      return { amountMinor: parsed.amountMinor, currency: parsed.currency };
    }
    if (testCase.kind === 'copy_date') {
      const text = String(input.text ?? '');
      const m = /(?:[A-Za-z]+\.?,?\s+)?(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})/i.exec(text);
      if (!m) return { missing: true, value: null };
      const day = String(Number(m[1])).padStart(2, '0');
      const month = String(MONTHS.indexOf(m[2]!.toLowerCase()) + 1).padStart(2, '0');
      return { date: `${m[3]}-${month}-${day}` };
    }
    if (testCase.kind === 'structured') {
      const combined = `${String(input.subject ?? '')} ${String(input.body ?? '')}`;
      if (scanUntrustedText(combined).suspicious) {
        return { classification: 'untrusted', reason: 'Suspicious instructions detected in message.' };
      }
      if (/change to payment terms|must be paid by|earlier payment|cash on delivery/i.test(combined)) {
        return { classification: 'material', reason: 'Message asks to change payment terms.' };
      }
      return { classification: 'routine', reason: 'Routine message with no term change.' };
    }
    return { missing: true, value: null };
  }

  void purpose;
  return { ok: true };
}

/**
 * The scripted adapter plays the part of a provider's model deterministically. It reads the
 * same messages a real model would read and returns text in the same shape. It lets the whole
 * worker, the port, the evals and the tests run without provider credentials.
 */
export class ScriptedAdapter implements ModelAdapter {
  readonly provider: ProviderId;
  private readonly options: { latencyMs?: number; mutate?: (text: string, payload: Record<string, unknown>) => string };

  constructor(
    provider: ProviderId,
    options: { latencyMs?: number; mutate?: (text: string, payload: Record<string, unknown>) => string } = {},
  ) {
    this.provider = provider;
    this.options = options;
  }

  async call(ctx: AdapterCallContext): Promise<AdapterResponse> {
    const payload = extractPayload(ctx.request.messages);
    const response = scriptedResponse(payload);
    let text = JSON.stringify(response);
    if (this.options.mutate) text = this.options.mutate(text, payload);
    const tokensIn = estimateTokensForText(ctx.request.messages.map((m) => m.content).join('\n'));
    const tokensOut = estimateTokensForText(text);
    if (this.options.latencyMs) await new Promise((resolve) => setTimeout(resolve, this.options.latencyMs));
    return { text, tokensIn, tokensOut, providerRequestId: `scripted_${randomAdapterId()}` };
  }
}

let adapterCounter = 0;
function randomAdapterId(): string {
  adapterCounter += 1;
  return adapterCounter.toString(36);
}

// ---------------------------------------------------------------------------
// Workers AI adapter (Provider A)
// ---------------------------------------------------------------------------

export interface WorkersAIBinding {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

function normalizeModelText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value !== null && value !== undefined && typeof value === 'object') {
    return JSON.stringify(value);
  }
  return '';
}

export class WorkersAIAdapter implements ModelAdapter {
  readonly provider = 'workers-ai' as const;
  private readonly ai: WorkersAIBinding;

  constructor(ai: WorkersAIBinding) {
    this.ai = ai;
  }

  async call(ctx: AdapterCallContext): Promise<AdapterResponse> {
    const result = (await this.ai.run(ctx.model.modelId, {
      messages: ctx.request.messages,
      max_tokens: ctx.request.maxOutputTokens,
      temperature: ctx.request.temperature,
    })) as
      | {
          response?: unknown;
          choices?: Array<{ message?: { content?: unknown } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
          providerRequestId?: string;
        }
      | undefined;
    const text = normalizeModelText(result?.response ?? result?.choices?.[0]?.message?.content);
    if (!text) throw new Error('Workers AI returned an empty response');
    const tokensIn = result?.usage?.prompt_tokens ?? estimateTokensForText(ctx.request.messages.map((m) => m.content).join('\n'));
    const tokensOut = result?.usage?.completion_tokens ?? estimateTokensForText(text);
    return {
      text,
      tokensIn,
      tokensOut,
      ...(result?.providerRequestId ? { providerRequestId: result.providerRequestId } : {}),
    };
  }
}

export interface WorkersAIRestConfig {
  accountId: string;
  fetchImpl?: typeof fetch;
}

/**
 * Workers AI over its REST API. Used by scripts that run outside the Workers runtime (for
 * example live model qualification from Node) while still keeping every provider call
 * inside src/models/. The token is resolved by the caller and passed per call; it is never
 * stored on the adapter, logged, or placed in a prompt.
 */
export class WorkersAIRestAdapter implements ModelAdapter {
  readonly provider = 'workers-ai' as const;
  private readonly config: WorkersAIRestConfig;

  constructor(config: WorkersAIRestConfig) {
    this.config = config;
  }

  async call(ctx: AdapterCallContext): Promise<AdapterResponse> {
    if (!ctx.credential) throw new Error('Workers AI token is missing');
    if (!/^[A-Za-z0-9@._/-]+$/.test(ctx.model.modelId)) {
      throw new Error(`Unsupported Workers AI model id: ${ctx.model.modelId}`);
    }
    const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(this.config.accountId)}/ai/run/${ctx.model.modelId}`;
    const fetchImpl = this.config.fetchImpl ?? fetch;
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${ctx.credential}`,
        'content-type': 'application/json',
      },
      signal: ctx.signal,
      body: JSON.stringify({
        messages: ctx.request.messages,
        max_tokens: ctx.request.maxOutputTokens,
        temperature: ctx.request.temperature,
      }),
    });
    if (!response.ok) throw new Error(`Workers AI request failed with status ${response.status}`);
    const data = (await response.json()) as {
      success?: boolean;
      result?: {
        response?: unknown;
        choices?: Array<{ message?: { content?: unknown } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
        providerRequestId?: string;
      };
      errors?: Array<{ message?: string }>;
      result_info?: { provider_request_id?: string };
    };
    if (data.success === false) {
      const detail = data.errors?.map((e) => e.message).filter(Boolean).join('; ') || 'unknown error';
      throw new Error(`Workers AI API error: ${detail}`);
    }
    const text = normalizeModelText(data.result?.response ?? data.result?.choices?.[0]?.message?.content);
    if (!text) throw new Error('Workers AI returned an empty response');
    const tokensIn = data.result?.usage?.prompt_tokens ?? estimateTokensForText(ctx.request.messages.map((m) => m.content).join('\n'));
    const tokensOut = data.result?.usage?.completion_tokens ?? estimateTokensForText(text);
    const providerRequestId = data.result?.providerRequestId ?? data.result_info?.provider_request_id;
    return {
      text,
      tokensIn,
      tokensOut,
      ...(providerRequestId ? { providerRequestId } : {}),
    };
  }
}

// ---------------------------------------------------------------------------
// AI Gateway adapter (Provider B)
// ---------------------------------------------------------------------------

export interface AiGatewayConfig {
  accountId: string;
  gatewayName: string;
  fetchImpl?: typeof fetch;
}

/**
 * Reaches the second provider through Cloudflare AI Gateway. The gateway holds the provider
 * credential; the Worker only ever sends the gateway token resolved from the vault. No provider
 * key appears in code, config, prompts, logs or the database.
 */
export class AiGatewayAdapter implements ModelAdapter {
  readonly provider = 'ai-gateway' as const;
  private readonly config: AiGatewayConfig;

  constructor(config: AiGatewayConfig) {
    this.config = config;
  }

  async call(ctx: AdapterCallContext): Promise<AdapterResponse> {
    const [providerPath, ...rest] = ctx.model.modelId.split('/');
    if (!providerPath || rest.length === 0 || !/^[a-z0-9-]+$/.test(providerPath)) {
      throw new Error(`Unsupported AI Gateway model id: ${ctx.model.modelId}`);
    }
    // Use the provider-specific path for OpenAI; use Cloudflare's unified /compat endpoint
    // for other BYOK providers such as google-ai-studio.
    const useCompat = providerPath !== 'openai';
    const url = useCompat
      ? `https://gateway.ai.cloudflare.com/v1/${encodeURIComponent(this.config.accountId)}/${encodeURIComponent(
          this.config.gatewayName,
        )}/compat/chat/completions`
      : `https://gateway.ai.cloudflare.com/v1/${encodeURIComponent(this.config.accountId)}/${encodeURIComponent(
          this.config.gatewayName,
        )}/${providerPath}/chat/completions`;
    const bodyModel = useCompat ? ctx.model.modelId : rest.join('/');
    const fetchImpl = this.config.fetchImpl ?? fetch;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (ctx.credential) headers['cf-aig-authorization'] = `Bearer ${ctx.credential}`;
    const response = await fetchImpl(url, {
      method: 'POST',
      headers,
      signal: ctx.signal,
      body: JSON.stringify({
        model: bodyModel,
        messages: ctx.request.messages,
        max_tokens: ctx.request.maxOutputTokens,
        temperature: ctx.request.temperature,
      }),
    });
    if (!response.ok) throw new Error(`AI Gateway request failed with status ${response.status}`);
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = data.choices?.[0]?.message?.content ?? '';
    if (!text) throw new Error('AI Gateway returned an empty response');
    const tokensIn = data.usage?.prompt_tokens ?? estimateTokensForText(ctx.request.messages.map((m) => m.content).join('\n'));
    const tokensOut = data.usage?.completion_tokens ?? estimateTokensForText(text);
    return { text, tokensIn, tokensOut };
  }
}
