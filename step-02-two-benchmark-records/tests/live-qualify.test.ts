import { describe, expect, it, vi } from 'vitest';
import { ScriptedAdapter, WorkersAIRestAdapter, type AdapterCallContext } from '../src/models/adapters.ts';
import { qualifyAndRecord, qualifyModelForDuty } from '../src/models/qualify.ts';
import { findModel } from '../src/models/catalog.ts';
import { MemoryStore } from '../src/records/store.ts';
import type { ModelAdapter } from '../src/models/adapters.ts';

function callContext(): AdapterCallContext {
  const model = findModel('workers-ai', '@cf/meta/llama-3.3-70b-instruct-fp8-fast')!;
  return {
    model,
    credential: 'test-token-not-a-real-secret',
    request: {
      orgId: 'org_acme-foods',
      dutyId: 'watch-bills',
      purpose: 'qualification',
      messages: [{ role: 'user', content: 'Reply only with JSON.' }],
      maxOutputTokens: 200,
      temperature: 0,
      timeoutMs: 30_000,
    },
  };
}

describe('live model qualification plumbing', () => {
  it('WorkersAIRestAdapter calls the REST endpoint with the per-call credential and reads usage', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          success: true,
          result: { response: '{"ok":true}', usage: { prompt_tokens: 12, completion_tokens: 4 } },
          result_info: { provider_request_id: 'req-live-1' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const adapter = new WorkersAIRestAdapter({ accountId: '0a4c8c1c4b9f4939aa85001eafce146d', fetchImpl: fetchImpl as unknown as typeof fetch });
    const response = await adapter.call(callContext());
    expect(response).toMatchObject({ text: '{"ok":true}', tokensIn: 12, tokensOut: 4, providerRequestId: 'req-live-1' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/0a4c8c1c4b9f4939aa85001eafce146d/ai/run/@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    );
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer test-token-not-a-real-secret');
    expect(String(init.body)).toContain('"max_tokens":200');
    expect(String(init.body)).not.toContain('test-token-not-a-real-secret');
  });

  it('WorkersAIRestAdapter refuses a missing credential or an unsuccessful API response', async () => {
    const adapter = new WorkersAIRestAdapter({ accountId: '0a4c8c1c4b9f4939aa85001eafce146d' });
    await expect(adapter.call({ ...callContext(), credential: undefined })).rejects.toThrow('Workers AI token is missing');

    const failing = new WorkersAIRestAdapter({
      accountId: '0a4c8c1c4b9f4939aa85001eafce146d',
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ success: false, errors: [{ message: 'bad model' }] }), { status: 200 })) as unknown as typeof fetch,
    });
    await expect(failing.call(callContext())).rejects.toThrow('Workers AI API error: bad model');
  });

  it('qualification passes the credential at call time and records measured latency in outbound rows', async () => {
    const store = new MemoryStore();
    const model = findModel('ai-gateway', 'openai/gpt-4.1-mini')!;
    let capturedCredential: string | undefined;
    const base = new ScriptedAdapter('ai-gateway');
    const adapter: ModelAdapter = {
      provider: 'ai-gateway',
      async call(ctx) {
        capturedCredential = ctx.credential;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return base.call(ctx);
      },
    };
    const nowIso = '2027-03-01T09:00:00+05:00';
    const result = await qualifyAndRecord({
      orgId: 'org_acme-foods',
      dutyId: 'watch-bills',
      model,
      adapter,
      nowIso,
      store,
      credential: 'test-token-not-a-real-secret',
    });
    expect(result.record.passed).toBe(true);
    expect(capturedCredential).toBe('test-token-not-a-real-secret');
    const rows = await store.list<{ purpose: string; latencyMs?: number; status: string }>('outbound_requests', 'org_acme-foods');
    expect(rows).toHaveLength(20);
    expect(rows.every((r) => r.purpose === 'qualification' && r.status === 'ok')).toBe(true);
    expect(rows.some((r) => (r.latencyMs ?? 0) >= 5)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('test-token-not-a-real-secret');
  });

  it('qualification timeout is recorded as a failed case rather than hanging', async () => {
    const model = findModel('workers-ai', '@cf/meta/llama-3.3-70b-instruct-fp8-fast')!;
    const hanging: ModelAdapter = {
      provider: 'workers-ai',
      call: () => new Promise(() => undefined),
    };
    const result = await qualifyModelForDuty({
      orgId: 'org_acme-foods',
      dutyId: 'watch-bills',
      model,
      adapter: hanging,
      nowIso: new Date().toISOString(),
      runs: 1,
      timeoutOverrideMs: 5,
    });
    expect(result.record.passed).toBe(false);
    expect(result.failedCases.length).toBe(20);
    expect(result.failedCases[0]?.reason).toContain('timed out');
  });
});
