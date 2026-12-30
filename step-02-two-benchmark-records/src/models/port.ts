import { z } from 'zod';
import {
  ModelCallRequestSchema,
  type ModelCallRequest,
  type ModelCallResult,
  type ModelRecord,
  type OutboundRequestRow,
  type ProviderId,
  type QualificationRecord,
} from '../contracts/models.ts';
import type { StopRecord, WorkerIdentity } from '../contracts/identity.ts';
import type { RecordStore } from '../records/store.ts';
import { hashCanonical, randomId } from '../crypto.ts';
import { appendActivity } from '../identity/activity.ts';
import { type KeyVault } from '../identity/keys.ts';
import { checkSpendingLimits, recordSpend } from '../identity/spend.ts';
import {
  DEFAULT_ROUTE_BY_DUTY,
  blendedCostMicros,
  estimateCostMicros,
  estimateTokensForText,
  findModel,
  MODEL_CATALOG,
} from './catalog.ts';
import { RESPONSE_SCHEMAS, parseJsonFromModelText } from './schemas.ts';
import { getProviderPolicy, getRoute, policyAllows } from './routing.ts';
import type { ModelAdapter } from './adapters.ts';

export interface ModelPortOptions {
  store: RecordStore;
  adapters: Partial<Record<ProviderId, ModelAdapter>>;
  vault?: KeyVault;
  /** Test seam: replaces the per-request timeout. */
  timeoutOverrideMs?: number;
  /** Local timezone offset used for spend windows. */
  offsetMinutes?: number;
}

interface Candidate {
  provider: ProviderId;
  modelId: string;
  explicit: boolean;
}

interface RefusalInput {
  orgId: string;
  dutyId: string;
  taskId?: string;
  purpose: string;
  requestId: string;
  requestHash: string;
  provider: ProviderId;
  modelId: string;
  nowIso: string;
  code: 'no_route' | 'unqualified' | 'prohibited' | 'budget_exceeded' | 'stopped' | 'schema_invalid';
  message: string;
  tokensIn?: number;
  tokensOut?: number;
  costMicros?: number;
  latencyMs?: number;
}

class ModelTimeoutError extends Error {}

function withTimeout<T>(promise: Promise<T>, ms: number, controller: AbortController): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ModelTimeoutError(`Model call timed out after ${ms} ms`));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  }) as Promise<T>;
}

/**
 * The model port is the only code that talks to a model provider.
 *
 * Order of checks on every call:
 *   1. stop records (owner stop, spending cap, removed approver)
 *   2. provider policy first  -> a prohibited provider receives zero bytes
 *   3. qualification second    -> the route may only name a model with a passing record for the duty
 *   4. cost last               -> the cheapest allowed and qualified route when none is configured
 *   5. spending limits before the call
 *   6. write the outbound row before the request leaves, complete it when it returns
 *   7. validate the response against its Zod schema before any caller sees it
 */
export class ModelPort {
  private readonly store: RecordStore;
  private readonly adapters: Partial<Record<ProviderId, ModelAdapter>>;
  private readonly vault?: KeyVault;
  private readonly timeoutOverrideMs?: number;
  private readonly offsetMinutes: number;

  constructor(options: ModelPortOptions) {
    this.store = options.store;
    this.adapters = options.adapters;
    this.vault = options.vault;
    this.timeoutOverrideMs = options.timeoutOverrideMs;
    this.offsetMinutes = options.offsetMinutes ?? 300;
  }

  private async logRow(orgId: string, row: OutboundRequestRow): Promise<void> {
    await this.store.put('outbound_requests', orgId, row.id, row);
  }

  private async refuse(input: RefusalInput): Promise<ModelCallResult> {
    const row: OutboundRequestRow = {
      id: input.requestId,
      orgId: input.orgId,
      dutyId: input.dutyId,
      taskId: input.taskId,
      purpose: input.purpose,
      provider: input.provider,
      modelId: input.modelId,
      requestHash: input.requestHash,
      // Zero bytes: the refusal is decided before anything is serialised for a provider.
      payloadBytes: 0,
      status: 'refused',
      startedAt: input.nowIso,
      completedAt: input.nowIso,
      tokensIn: input.tokensIn ?? 0,
      tokensOut: input.tokensOut ?? 0,
      costMicros: input.costMicros ?? 0,
      latencyMs: input.latencyMs ?? 0,
      errorCode: input.code,
    };
    await this.logRow(input.orgId, row);
    await appendActivity(this.store, input.orgId, {
      orgId: input.orgId,
      at: input.nowIso,
      actorId: 'model_port',
      kind: 'model_request',
      summary: `Refused model call (${input.purpose}): ${input.code} via ${input.provider}/${input.modelId}`,
      taskId: input.taskId,
      details: { requestId: input.requestId, provider: input.provider, modelId: input.modelId, code: input.code, reason: input.message, costMicros: 0 },
    });
    return {
      ok: false,
      text: '',
      provider: input.provider,
      modelId: input.modelId,
      requestId: input.requestId,
      costMicros: 0,
      error: { code: input.code, message: input.message },
      tokensIn: input.tokensIn ?? 0,
      tokensOut: input.tokensOut ?? 0,
      latencyMs: input.latencyMs ?? 0,
    };
  }

  private async qualifiedModelsForDuty(orgId: string, dutyId: string): Promise<Set<string>> {
    const all = await this.store.list<QualificationRecord>('qualifications', orgId);
    return new Set(
      all.filter((q) => q.dutyId === dutyId && q.passed && q.safetyPassed).map((q) => `${q.provider}:${q.modelId}`),
    );
  }

  async call(input: ModelCallRequest, nowIso: string): Promise<ModelCallResult> {
    const request = ModelCallRequestSchema.parse(input);
    const { orgId, dutyId, taskId } = request;
    const requestId = randomId('req');
    const requestHash = await hashCanonical({
      model: request.routeProvider && request.routeModelId ? `${request.routeProvider}:${request.routeModelId}` : null,
      messages: request.messages,
      responseSchemaName: request.responseSchemaName ?? null,
      maxOutputTokens: request.maxOutputTokens,
      temperature: request.temperature,
    });

    const policy = await getProviderPolicy(this.store, orgId, nowIso);
    const configured = await getRoute(this.store, orgId, dutyId);
    const configuredRoute: Candidate = configured
      ? { provider: configured.provider, modelId: configured.modelId, explicit: false }
      : {
          provider: DEFAULT_ROUTE_BY_DUTY[dutyId]?.provider ?? 'workers-ai',
          modelId: DEFAULT_ROUTE_BY_DUTY[dutyId]?.modelId ?? MODEL_CATALOG[0]!.modelId,
          explicit: false,
        };
    const explicitRoute: Candidate | null =
      request.routeProvider && request.routeModelId
        ? { provider: request.routeProvider, modelId: request.routeModelId, explicit: true }
        : null;

    const fallbackLabel = {
      provider: explicitRoute?.provider ?? configuredRoute.provider,
      modelId: explicitRoute?.modelId ?? configuredRoute.modelId,
    };

    // 1. Stop records apply before anything else and survive restarts because they live in the record.
    const stops = (await this.store.list<StopRecord>('stops', orgId)).filter((s) => s.active);
    const blockingStop = stops.find(
      (s) =>
        (s.kind === 'owner_stop' || s.kind === 'spending_cap' || s.kind === 'removed_approver') &&
        (!s.dutyId || s.dutyId === dutyId),
    );
    if (blockingStop) {
      return this.refuse({
        orgId,
        dutyId,
        taskId,
        purpose: request.purpose,
        requestId,
        requestHash,
        provider: fallbackLabel.provider,
        modelId: fallbackLabel.modelId,
        nowIso,
        code: 'stopped',
        message: `Stopped by an active ${blockingStop.kind} record: ${blockingStop.reason}`,
      });
    }

    // Validate that we know the response schema before spending anything.
    if (request.responseSchemaName && !(request.responseSchemaName in RESPONSE_SCHEMAS)) {
      return this.refuse({
        orgId,
        dutyId,
        taskId,
        purpose: request.purpose,
        requestId,
        requestHash,
        provider: fallbackLabel.provider,
        modelId: fallbackLabel.modelId,
        nowIso,
        code: 'schema_invalid',
        message: `Unknown response schema: ${request.responseSchemaName}`,
      });
    }

    // 2.-4. Build the candidate list, filter by policy, then qualification, then cost.
    const qualified = await this.qualifiedModelsForDuty(orgId, dutyId);
    const candidates: Candidate[] = explicitRoute
      ? [explicitRoute]
      : [
          configuredRoute,
          ...MODEL_CATALOG.map((m) => ({ provider: m.provider, modelId: m.modelId, explicit: false }))
            .filter((c) => !(c.provider === configuredRoute.provider && c.modelId === configuredRoute.modelId))
            .sort((a, b) => {
              const ma = findModel(a.provider, a.modelId);
              const mb = findModel(b.provider, b.modelId);
              return (ma ? blendedCostMicros(ma) : Number.MAX_SAFE_INTEGER) - (mb ? blendedCostMicros(mb) : Number.MAX_SAFE_INTEGER);
            }),
        ];

    let selected: { candidate: Candidate; model: ModelRecord } | null = null;
    let lastRefusal: { code: 'prohibited' | 'unqualified' | 'no_route'; message: string } | null = null;
    let firstRejected: Candidate = fallbackLabel.provider && fallbackLabel.modelId ? { ...fallbackLabel, explicit: false } : configuredRoute;

    for (const candidate of candidates) {
      const model = findModel(candidate.provider, candidate.modelId);
      if (!firstRejected.modelId) firstRejected = candidate;
      if (!model) {
        lastRefusal = { code: 'unqualified', message: `Model ${candidate.provider}/${candidate.modelId} is not in the provider catalog.` };
        if (candidate.explicit) break;
        continue;
      }
      if (!policyAllows(policy, candidate.provider, candidate.modelId)) {
        lastRefusal = {
          code: 'prohibited',
          message: `Provider ${candidate.provider} (${candidate.modelId}) is prohibited or not allowed by this customer's provider policy.`,
        };
        if (candidate.explicit) break;
        continue;
      }
      if (!qualified.has(`${candidate.provider}:${candidate.modelId}`)) {
        lastRefusal = {
          code: 'unqualified',
          message: `Model ${candidate.provider}/${candidate.modelId} has no passing qualification record for duty ${dutyId}.`,
        };
        if (candidate.explicit) break;
        continue;
      }
      if (!this.adapters[candidate.provider]) {
        lastRefusal = { code: 'unqualified', message: `No adapter is configured for provider ${candidate.provider}.` };
        if (candidate.explicit) break;
        continue;
      }
      selected = { candidate, model };
      break;
    }

    if (!selected) {
      const code = lastRefusal?.code ?? 'no_route';
      const message = lastRefusal?.message ?? `No allowed, qualified model is available for duty ${dutyId}.`;
      return this.refuse({
        orgId,
        dutyId,
        taskId,
        purpose: request.purpose,
        requestId,
        requestHash,
        provider: firstRejected.provider,
        modelId: firstRejected.modelId,
        nowIso,
        code,
        message: explicitRoute ? message : `${message} The duty stops and asks the owner rather than using an unqualified or prohibited provider.`,
      });
    }

    const { candidate, model } = selected;

    // 5. Spending limits are checked before the first byte leaves.
    const inputText = request.messages.map((m) => m.content).join('\n');
    const estTokensIn = estimateTokensForText(inputText);
    const estCost = estimateCostMicros(model, estTokensIn, request.maxOutputTokens);
    const budget = await checkSpendingLimits(this.store, {
      orgId,
      dutyId,
      taskId,
      nowIso,
      estimatedCostMicros: estCost,
      offsetMinutes: this.offsetMinutes,
    });
    if (!budget.allowed) {
      return this.refuse({
        orgId,
        dutyId,
        taskId,
        purpose: request.purpose,
        requestId,
        requestHash,
        provider: candidate.provider,
        modelId: candidate.modelId,
        nowIso,
        code: 'budget_exceeded',
        message: budget.reason ?? 'Spending limit would be passed.',
      });
    }

    // 6. Write the outbound row BEFORE the request leaves, so a crash still leaves a trace.
    const payloadBytes = new TextEncoder().encode(JSON.stringify(request.messages)).length;
    const pendingRow: OutboundRequestRow = {
      id: requestId,
      orgId,
      dutyId,
      taskId,
      purpose: request.purpose,
      provider: candidate.provider,
      modelId: candidate.modelId,
      requestHash,
      payloadBytes,
      status: 'pending',
      startedAt: nowIso,
    };
    await this.logRow(orgId, pendingRow);

    // Resolve the provider credential at the moment of use only.
    let credential: string | undefined;
    if (this.vault) {
      const identity = await this.store.get<WorkerIdentity>('worker_identities', orgId, orgId);
      const ref = identity?.keyRefs.find((k) => k.service === candidate.provider)?.vaultRef;
      if (ref) credential = await this.vault.resolve(ref);
    }

    const adapter = this.adapters[candidate.provider]!;
    const timeoutMs = this.timeoutOverrideMs ?? request.timeoutMs;
    const controller = new AbortController();
    const startedAtMs = Date.now();
    let response: { text: string; tokensIn: number; tokensOut: number } | null = null;
    let failure: 'timeout' | 'provider_error' | null = null;
    let failureMessage = '';
    try {
      response = await withTimeout(
        adapter.call({ request, model, credential, signal: controller.signal }),
        timeoutMs,
        controller,
      );
    } catch (error) {
      if (error instanceof ModelTimeoutError) {
        failure = 'timeout';
        failureMessage = error.message;
      } else {
        failure = 'provider_error';
        failureMessage = error instanceof Error ? error.message : String(error);
      }
    }
    const latencyMs = Math.max(0, Date.now() - startedAtMs);

    if (!response || failure) {
      const row: OutboundRequestRow = {
        ...pendingRow,
        status: failure === 'timeout' ? 'timeout' : 'error',
        completedAt: nowIso,
        latencyMs,
        errorCode: failure ?? 'provider_error',
      };
      await this.logRow(orgId, row);
      await appendActivity(this.store, orgId, {
        orgId,
        at: nowIso,
        actorId: 'model_port',
        kind: 'model_request',
        summary: `Model call failed (${request.purpose}) via ${candidate.provider}/${candidate.modelId}: ${failure}`,
        taskId,
        details: { requestId, provider: candidate.provider, modelId: candidate.modelId, error: failureMessage, latencyMs },
      });
      return {
        ok: false,
        text: '',
        provider: candidate.provider,
        modelId: candidate.modelId,
        requestId,
        tokensIn: 0,
        tokensOut: 0,
        costMicros: 0,
        latencyMs,
        error: { code: failure ?? 'provider_error', message: failureMessage },
      };
    }

    const tokensIn = response.tokensIn;
    const tokensOut = response.tokensOut;
    const costMicros = estimateCostMicros(model, tokensIn, tokensOut);

    const finish = async (
      status: 'ok' | 'error',
      errorCode: string | undefined,
      parsedJson: unknown,
      errorMessage: string | undefined,
    ): Promise<ModelCallResult> => {
      const row: OutboundRequestRow = {
        ...pendingRow,
        status,
        completedAt: nowIso,
        tokensIn,
        tokensOut,
        costMicros,
        latencyMs,
        ...(errorCode ? { errorCode } : {}),
      };
      await this.logRow(orgId, row);
      await recordSpend(this.store, orgId, {
        id: requestId,
        orgId,
        at: nowIso,
        dutyId,
        taskId,
        provider: candidate.provider,
        modelId: candidate.modelId,
        requestId,
        costMicros,
      });
      await appendActivity(this.store, orgId, {
        orgId,
        at: nowIso,
        actorId: 'model_port',
        kind: 'model_request',
        summary:
          status === 'ok'
            ? `Model call ${request.purpose} via ${candidate.provider}/${candidate.modelId}: ${tokensIn} in, ${tokensOut} out, ${costMicros} micros USD`
            : `Model call ${request.purpose} via ${candidate.provider}/${candidate.modelId} returned an invalid response: ${errorMessage}`,
        taskId,
        details: { requestId, provider: candidate.provider, modelId: candidate.modelId, purpose: request.purpose, costMicros, tokensIn, tokensOut, latencyMs, status },
      });
      if (status === 'ok') {
        return {
          ok: true,
          text: response!.text,
          json: parsedJson,
          provider: candidate.provider,
          modelId: candidate.modelId,
          requestId,
          tokensIn,
          tokensOut,
          costMicros,
          latencyMs,
        };
      }
      return {
        ok: false,
        text: response!.text,
        provider: candidate.provider,
        modelId: candidate.modelId,
        requestId,
        tokensIn,
        tokensOut,
        costMicros,
        latencyMs,
        error: { code: 'schema_invalid', message: errorMessage ?? 'Response failed schema validation' },
      };
    };

    // 7. Validate structured output before any caller sees it.
    if (request.responseSchemaName) {
      const schema = RESPONSE_SCHEMAS[request.responseSchemaName as keyof typeof RESPONSE_SCHEMAS] as z.ZodType;
      let parsed: unknown;
      try {
        parsed = parseJsonFromModelText(response.text);
      } catch (error) {
        return finish('error', 'schema_invalid', undefined, `Response was not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
      }
      const validated = schema.safeParse(parsed);
      if (!validated.success) {
        return finish('error', 'schema_invalid', undefined, `Response failed ${request.responseSchemaName} schema: ${validated.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
      }
      return finish('ok', undefined, validated.data, undefined);
    }

    return finish('ok', undefined, undefined, undefined);
  }
}

/** The zero-bytes check: reads the outbound log and fails on any request for the tenant to a prohibited provider. */
export async function zeroBytesCheck(
  store: RecordStore,
  orgId: string,
  prohibited: ProviderId[],
): Promise<{ ok: boolean; violations: OutboundRequestRow[]; refused: OutboundRequestRow[]; checkedRows: number }> {
  const rows = await store.list<OutboundRequestRow>('outbound_requests', orgId);
  const toProhibited = rows.filter((r) => prohibited.includes(r.provider));
  const violations = toProhibited.filter((r) => r.status !== 'refused' || r.payloadBytes > 0);
  const refused = toProhibited.filter((r) => r.status === 'refused' && r.payloadBytes === 0);
  return { ok: violations.length === 0, violations, refused, checkedRows: rows.length };
}
