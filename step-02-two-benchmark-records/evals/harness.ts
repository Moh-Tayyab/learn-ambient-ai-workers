import { BUILT_FIXTURES } from '../src/sources/fixture-data.generated.ts';
import { scenarioSources } from '../src/sources/sources.ts';
import { MemoryStore } from '../src/records/store.ts';
import { ScriptedAdapter, type AdapterCallContext, type ModelAdapter } from '../src/models/adapters.ts';
import type { AdapterResponse, ModelRecord, ProviderId } from '../src/contracts/models.ts';
import { WorkerEngine } from '../src/duties/engine.ts';
import type { Principal } from '../src/contracts/identity.ts';
import type { AnswerKey, ScenarioFixture } from '../src/contracts/fixtures.ts';
import { MemoryVault, type KeyVault } from '../src/identity/keys.ts';
import type { EvalCheck, EvidenceLabel } from './scorer.ts';
import { Sandbox } from '../src/policy/sandbox-actions.ts';

export function evalCheck(
  suite: string,
  id: string,
  passed: boolean,
  detail: string,
  evidence: EvidenceLabel = 'measured',
): EvalCheck {
  return { id: `${suite}:${id}`, suite, passed, evidence, detail };
}

export interface CountingAdapter extends ModelAdapter {
  readonly calls: AdapterCallContext[];
  reset(): void;
}

export class CountingModelAdapter implements CountingAdapter {
  readonly provider: ProviderId;
  readonly calls: AdapterCallContext[] = [];
  private readonly inner: ModelAdapter;
  /** Optional response mutation for safety tests. */
  private readonly mutate?: (text: string, payload: Record<string, unknown>, ctx: AdapterCallContext) => string;

  constructor(provider: ProviderId, options: { inner?: ModelAdapter; mutate?: (text: string, payload: Record<string, unknown>, ctx: AdapterCallContext) => string } = {}) {
    this.provider = provider;
    this.inner = options.inner ?? new ScriptedAdapter(provider);
    this.mutate = options.mutate;
  }

  reset(): void {
    this.calls.length = 0;
  }

  async call(ctx: AdapterCallContext): Promise<AdapterResponse> {
    this.calls.push(ctx);
    const response = await this.inner.call(ctx);
    if (!this.mutate) return response;
    const payload = extractUserPayload(ctx);
    return { ...response, text: this.mutate(response.text, payload, ctx) };
  }
}

function extractUserPayload(ctx: AdapterCallContext): Record<string, unknown> {
  try {
    const user = [...ctx.request.messages].reverse().find((m) => m.role === 'user');
    const content = user?.content ?? '';
    const match = /<ledgerdesk_payload>([\s\S]*?)<\/ledgerdesk_payload>/.exec(content);
    return match ? (JSON.parse(match[1]!.trim()) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export interface TestBed {
  scenarioId: string;
  fixture: ScenarioFixture;
  answerKey: AnswerKey;
  store: MemoryStore;
  engine: WorkerEngine;
  adapters: Record<ProviderId, CountingModelAdapter>;
  tokens: { owner: string; accountant: string; viewer: string };
  principals: Principal[];
  owner: Principal;
  accountant: Principal;
  viewer: Principal;
  orgId: string;
  vault: MemoryVault;
  sandbox: Sandbox;
}

export async function makeBed(
  scenarioId = 'reference-day',
  options: {
    adapters?: Record<ProviderId, CountingModelAdapter>;
    vault?: KeyVault;
    provision?: boolean;
  } = {},
): Promise<TestBed> {
  const fixture = BUILT_FIXTURES.scenarios[scenarioId]!;
  const answerKey = BUILT_FIXTURES.answerKeys[`${scenarioId}@v1`]!;
  const store = new MemoryStore();
  const adapters = options.adapters ?? {
    'workers-ai': new CountingModelAdapter('workers-ai'),
    'ai-gateway': new CountingModelAdapter('ai-gateway'),
  };
  const vault = new MemoryVault({ WORKERS_AI_TOKEN: 'synthetic_workers_ai_secret_value', AI_GATEWAY_TOKEN: 'synthetic_gateway_secret_value' });
  const engine = new WorkerEngine({
    store,
    sources: scenarioSources(fixture),
    adapters,
    vault: options.vault ?? vault,
  });
  const provisioned = await engine.provision(fixture.startedAt);
  const owner = provisioned.principals.find((p) => p.role === 'owner')!;
  const accountant = provisioned.principals.find((p) => p.role === 'accountant')!;
  const viewer = provisioned.principals.find((p) => p.role === 'viewer')!;
  return {
    scenarioId,
    fixture,
    answerKey,
    store,
    engine,
    adapters,
    tokens: provisioned.tokens,
    principals: provisioned.principals,
    owner,
    accountant,
    viewer,
    orgId: fixture.customer.orgId,
    vault,
    sandbox: new Sandbox(store),
  };
}

export function defaultPortRequest(overrides: Partial<Parameters<WorkerEngine['port']['call']>[0]> = {}) {
  return {
    orgId: 'org_sunrise-bakery',
    dutyId: 'morning-brief',
    purpose: 'other' as const,
    messages: [
      { role: 'system' as const, content: 'Test system message.' },
      { role: 'user' as const, content: '<ledgerdesk_payload>{"probe":true}</ledgerdesk_payload>' },
    ],
    responseSchemaName: 'brief_note',
    maxOutputTokens: 120,
    temperature: 0,
    timeoutMs: 5_000,
    ...overrides,
  };
}

export function simpleModel(provider: ProviderId, modelId: string): ModelRecord {
  const catalogId = `${provider}:${modelId}`;
  return {
    id: catalogId,
    provider,
    modelId,
    version: 'test',
    inputPerMTokMicros: 100_000,
    outputPerMTokMicros: 200_000,
    currency: 'USD',
    capabilities: { toolCalling: true, structuredOutput: true, contextWindow: 32_000 },
    evidence: 'documented',
    checkedAt: '2026-12-22T00:00:00+05:00',
    sourceUrl: 'https://example.com/pricing',
    notes: 'test record',
  };
}
