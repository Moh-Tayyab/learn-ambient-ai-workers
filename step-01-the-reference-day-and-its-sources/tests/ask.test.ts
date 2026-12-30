import { describe, expect, it } from 'vitest';
import { BUILT_FIXTURES } from '../src/sources/fixture-data.generated.ts';
import { scenarioSources } from '../src/sources/sources.ts';
import { MemoryStore } from '../src/records/store.ts';
import { WorkerEngine } from '../src/duties/engine.ts';
import { ScriptedAdapter, type ModelAdapter } from '../src/models/adapters.ts';
import { SourcesMcpClient } from '../src/sources/mcp-client.ts';
import { signSourcesToken } from '../src/contracts/sources-auth.ts';
import { handleSourcesRequest, type SourcesEnv } from '../sources/src/index.ts';
import type { ActivityRecord } from '../src/contracts/identity.ts';

const SECRET = 'step-01-test-sources-signing-secret';
const SOURCES_URL = 'https://ambient-step-01-sources.moh-tayyab.workers.dev';
const ENV: SourcesEnv = { SOURCES_AUTH_SECRET: SECRET, SOURCES_PUBLIC_URL: SOURCES_URL };

function makeFetch(): typeof fetch {
  return async (input, init) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    return handleSourcesRequest(request, ENV);
  };
}

async function setup(options: { providerAdapter?: ModelAdapter; scenario?: string } = {}) {
  const scenario = options.scenario ?? 'reference-day';
  const fixture = BUILT_FIXTURES.scenarios[scenario]!;
  const store = new MemoryStore();
  const baseAdapters = {
    'workers-ai': new ScriptedAdapter('workers-ai'),
    'ai-gateway': new ScriptedAdapter('ai-gateway'),
  };
  const provisioner = new WorkerEngine({ store, sources: scenarioSources(fixture), adapters: baseAdapters });
  await provisioner.provision(fixture.startedAt);
  const engine = new WorkerEngine({
    store,
    sources: scenarioSources(fixture),
    adapters: {
      'workers-ai': options.providerAdapter ?? new ScriptedAdapter('workers-ai'),
      'ai-gateway': new ScriptedAdapter('ai-gateway'),
    },
  });
  const token = await signSourcesToken(SECRET, { orgId: fixture.customer.orgId });
  const client = new SourcesMcpClient({ url: SOURCES_URL, token, fetchImpl: makeFetch() });
  return { engine, client, store, fixture };
}

function proposalAdapter(proposal: { answer: string; sourceIds: string[] }): ModelAdapter {
  return new ScriptedAdapter('workers-ai', {
    mutate: () => JSON.stringify(proposal),
  });
}

describe('level-0 ask path through the sandbox sources MCP server', () => {
  it('answers from the MCP snapshot, validates citations and records budget and cost', async () => {
    const { engine, client, store } = await setup();
    try {
      const result = await engine.answerLevel0Question({
        question: 'What do I owe this week, and can I cover payroll?',
        nowIso: '2027-03-03T07:00:00+05:00',
        sourcesReader: client,
      });
      expect(result.ok).toBe(true);
      expect(result.status).toBe('answered');
      expect(result.orgId).toBe('org_sunrise-bakery');
      expect(result.answer).toContain('PKR 210,000');
      expect(result.answer).toContain('PKR 84,000');
      expect(result.answer).toContain('PKR 120,000');
      expect(result.citations.length).toBeGreaterThan(0);
      for (const citation of result.citations) {
        expect(citation.link).toContain('/source/org_sunrise-bakery/');
        expect(citation.link).toContain('at=2027-03-03T07%3A00%3A00%2B05%3A00');
      }
      expect(result.citations.map((c) => c.sourceId)).toContain('bank_open_20270303');
      expect(result.citations.map((c) => c.sourceId)).toContain('doc_mf_2291');
      expect(result.budget).toEqual({ maxTurns: 1, maxSeconds: 10, maxCostMicros: 100_000 });
      expect(result.usage.turns).toBe(1);
      expect(result.usage.costMicros).toBeGreaterThan(0);
      expect(result.usage.elapsedMs).toBeGreaterThanOrEqual(0);

      const activity = await store.list<ActivityRecord>('activity', 'org_sunrise-bakery');
      const askRuns = activity.filter((row) => row.actorId === 'level0_ask');
      expect(askRuns).toHaveLength(1);
      const details = askRuns[0]!.details.askRun as {
        budget: { maxTurns: number; maxSeconds: number; maxCostMicros: number };
        usage: { costMicros: number };
        citationIds: string[];
      };
      expect(details.budget.maxTurns).toBe(1);
      expect(details.usage.costMicros).toBe(result.usage.costMicros);
      expect(details.citationIds).toContain('doc_mf_2291');
    } finally {
      await client.close();
    }
  });

  it('refuses a proposal that cites a source not arrived by the simulated clock', async () => {
    const { engine, client } = await setup({
      providerAdapter: proposalAdapter({
        answer: 'Invoice GP-8841 from Gulf Pack is due 2027-03-15.',
        sourceIds: ['doc_gulfpack_invoice_gp_8841'],
      }),
    });
    try {
      const result = await engine.answerLevel0Question({
        question: 'What is due from Gulf Pack?',
        nowIso: '2027-03-03T07:00:00+05:00',
        sourcesReader: client,
      });
      expect(result.ok).toBe(false);
      expect(result.status).toBe('invalid_citation');
      expect(result.error).toContain('doc_gulfpack_invoice_gp_8841');
    } finally {
      await client.close();
    }
  });

  it('refuses a proposal with an invented figure or a date not in the sources', async () => {
    const invented = await setup({
      providerAdapter: proposalAdapter({
        answer: 'The balance is PKR 999,000.',
        sourceIds: ['bank_open_20270303'],
      }),
    });
    try {
      const result = await invented.engine.answerLevel0Question({
        question: 'What is the balance?',
        nowIso: '2027-03-03T07:00:00+05:00',
        sourcesReader: invented.client,
      });
      expect(result.ok).toBe(false);
      expect(result.status).toBe('invalid_figure');
      expect(result.error).toContain('999,000');
    } finally {
      await invented.client.close();
    }

    const badDate = await setup({
      providerAdapter: proposalAdapter({
        answer: 'Invoice MF-2291 is due on 12 March 2030.',
        sourceIds: ['doc_mf_2291'],
      }),
    });
    try {
      const result = await badDate.engine.answerLevel0Question({
        question: 'When is MF-2291 due?',
        nowIso: '2027-03-03T07:00:00+05:00',
        sourcesReader: badDate.client,
      });
      expect(result.ok).toBe(false);
      expect(result.status).toBe('invalid_date');
      expect(result.error).toContain('2030-03-12');
    } finally {
      await badDate.client.close();
    }
  });

  it('refuses another tenant source ID even when the model names it', async () => {
    const { engine, client } = await setup({
      providerAdapter: proposalAdapter({
        answer: 'Invoice MF-2291 from Crescent Sweets is due 2027-03-05.',
        sourceIds: ['doc_crescent_mf_2291'],
      }),
    });
    try {
      const result = await engine.answerLevel0Question({
        question: 'Where is MF-2291 from?',
        nowIso: '2027-03-03T07:00:00+05:00',
        sourcesReader: client,
      });
      expect(result.ok).toBe(false);
      expect(result.status).toBe('refused');
      expect(result.error).toContain('Crescent Sweets');
      expect(result.error).toContain('doc_crescent_mf_2291');
    } finally {
      await client.close();
    }
  });

  it('enforces and records the per-run cost cap', async () => {
    const { engine, client } = await setup();
    try {
      const result = await engine.answerLevel0Question({
        question: 'What is the balance?',
        nowIso: '2027-03-03T07:00:00+05:00',
        sourcesReader: client,
        budget: { maxTurns: 1, maxSeconds: 10, maxCostMicros: 0 },
      });
      expect(result.ok).toBe(false);
      expect(result.status).toBe('budget_exceeded');
      expect(result.budget.maxCostMicros).toBe(0);
      expect(result.usage.costMicros).toBeGreaterThan(0);
    } finally {
      await client.close();
    }
  });

  it('answers at the 08:30 clock only with rows that had arrived by then', async () => {
    const { engine, client } = await setup();
    try {
      const result = await engine.answerLevel0Question({
        question: 'What is the balance after the oven repair?',
        nowIso: '2027-03-03T08:30:00+05:00',
        sourcesReader: client,
      });
      expect(result.ok).toBe(true);
      expect(result.answer).toContain('PKR 150,000');
      expect(result.citations.map((c) => c.sourceId)).toContain('txn_20270303_0830_oven_repair');
    } finally {
      await client.close();
    }
  });
});
