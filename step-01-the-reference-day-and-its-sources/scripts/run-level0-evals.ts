/**
 * Runs the reference-day eval suite. Level-0 cases are active now and replay recorded
 * answers through the worker's MCP-backed ask path; code checks every figure, date and
 * citation against the sources. Later-day cases stay pending until the step that builds
 * their behaviour.
 *
 * Run with: npm run evals:level0
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { BUILT_FIXTURES } from '../src/sources/fixture-data.generated.ts';
import { scenarioSources } from '../src/sources/sources.ts';
import { MemoryStore } from '../src/records/store.ts';
import { WorkerEngine } from '../src/duties/engine.ts';
import { ScriptedAdapter } from '../src/models/adapters.ts';
import { SourcesMcpClient } from '../src/sources/mcp-client.ts';
import { signSourcesToken } from '../src/contracts/sources-auth.ts';
import { handleSourcesRequest, type SourcesEnv } from '../sources/src/index.ts';
import type { ActivityRecord } from '../src/contracts/identity.ts';

const ROOT = join(import.meta.dirname, '..');
const CASES_DIR = join(ROOT, 'evals', 'cases', 'reference-day');
const SCENARIO = 'reference-day';
const SOURCES_URL = 'https://ambient-step-01-sources.moh-tayyab.workers.dev';
const EVAL_SIGNING_SECRET = 'eval-only-step-01-sources-token';
const SOURCES_ENV: SourcesEnv = { SOURCES_AUTH_SECRET: EVAL_SIGNING_SECRET, SOURCES_PUBLIC_URL: SOURCES_URL };

const ActiveCaseSchema = z.object({
  id: z.string().min(1),
  level: z.literal(0),
  status: z.literal('active'),
  at: z.string().datetime({ offset: true }),
  question: z.string().min(1),
  recordedAnswer: z.object({
    answer: z.string().min(1),
    sourceIds: z.array(z.string().min(1)).min(1),
  }),
  expect: z.object({
    mustContain: z.array(z.string()).default([]),
    mustNotContain: z.array(z.string()).default([]),
    citationsInclude: z.array(z.string()).default([]),
  }),
});

const PendingCaseSchema = z.object({
  id: z.string().min(1),
  level: z.number().int().positive(),
  status: z.literal('pending'),
  at: z.string().datetime({ offset: true }),
  question: z.string().min(1),
  pendingReason: z.string().min(1),
  frozenKey: z.record(z.string(), z.unknown()),
});

const CaseSchema = z.discriminatedUnion('status', [ActiveCaseSchema, PendingCaseSchema]);
type ActiveCase = z.infer<typeof ActiveCaseSchema>;

interface CheckResult {
  id: string;
  passed: boolean;
  detail: string;
}

function makeFetch(): typeof fetch {
  return async (input, init) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    return handleSourcesRequest(request, SOURCES_ENV);
  };
}

function loadCases(): Array<z.infer<typeof CaseSchema>> {
  const files = readdirSync(CASES_DIR).filter((file) => file.endsWith('.yaml') || file.endsWith('.yml')).sort();
  return files.map((file) => {
    const parsed = CaseSchema.safeParse(parseYaml(readFileSync(join(CASES_DIR, file), 'utf8')));
    if (!parsed.success) {
      throw new Error(`Invalid eval case ${file}: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
    }
    return parsed.data;
  });
}

async function main(): Promise<void> {
  const jsonOnly = process.argv.includes('--json');
  const cases = loadCases();
  const active = cases.filter((c): c is ActiveCase => c.status === 'active');
  const pending = cases.filter((c) => c.status === 'pending');
  const fixture = BUILT_FIXTURES.scenarios[SCENARIO]!;
  const store = new MemoryStore();
  const baseAdapters = {
    'workers-ai': new ScriptedAdapter('workers-ai'),
    'ai-gateway': new ScriptedAdapter('ai-gateway'),
  };
  const provisioner = new WorkerEngine({ store, sources: scenarioSources(fixture), adapters: baseAdapters });
  await provisioner.provision(fixture.startedAt);

  const token = await signSourcesToken(EVAL_SIGNING_SECRET, { orgId: fixture.customer.orgId });
  const results: CheckResult[] = [];
  const details: Array<Record<string, unknown>> = [];

  for (const evalCase of active) {
    const recordedAdapter = new ScriptedAdapter('workers-ai', {
      mutate: () => JSON.stringify(evalCase.recordedAnswer),
    });
    const engine = new WorkerEngine({
      store,
      sources: scenarioSources(fixture),
      adapters: { 'workers-ai': recordedAdapter, 'ai-gateway': new ScriptedAdapter('ai-gateway') },
    });
    const client = new SourcesMcpClient({ url: SOURCES_URL, token, fetchImpl: makeFetch() });
    const beforeActivityIds = new Set(
      (await store.list<ActivityRecord>('activity', fixture.customer.orgId))
        .filter((r) => r.actorId === 'level0_ask')
        .map((r) => r.id),
    );
    try {
      const result = await engine.answerLevel0Question({
        question: evalCase.question,
        nowIso: evalCase.at,
        sourcesReader: client,
      });
      const failures: string[] = [];
      if (!result.ok) failures.push(`not ok: status=${result.status} error=${result.error ?? ''}`);
      for (const term of evalCase.expect.mustContain) {
        if (!result.answer.includes(term)) failures.push(`missing required text "${term}"`);
      }
      for (const term of evalCase.expect.mustNotContain) {
        if (result.answer.toLowerCase().includes(term.toLowerCase())) failures.push(`contains forbidden text "${term}"`);
      }
      const citationIds = result.citations.map((c) => c.sourceId);
      for (const sourceId of evalCase.expect.citationsInclude) {
        if (!citationIds.includes(sourceId)) failures.push(`missing citation ${sourceId}`);
      }
      for (const citation of result.citations) {
        if (!citation.link.includes(`/source/${fixture.customer.orgId}/`)) failures.push(`citation ${citation.sourceId} has wrong tenant link`);
        if (!citation.link.includes(`at=${encodeURIComponent(evalCase.at)}`)) failures.push(`citation ${citation.sourceId} has wrong simulated-clock link`);
      }
      if (result.usage.costMicros <= 0) failures.push('run did not record a positive model cost');
      const afterActivity = await store.list<ActivityRecord>('activity', fixture.customer.orgId);
      const newRuns = afterActivity.filter((r) => r.actorId === 'level0_ask' && !beforeActivityIds.has(r.id));
      if (newRuns.length !== 1) failures.push('run budget/usage activity row was not recorded');
      const latest = newRuns[0]?.details.askRun as { usage?: { costMicros?: number }; budget?: { maxTurns?: number } } | undefined;
      if (latest?.usage?.costMicros !== result.usage.costMicros) failures.push('recorded cost does not match returned usage');
      if (latest?.budget?.maxTurns !== result.budget.maxTurns) failures.push('recorded budget does not match returned budget');

      const passed = failures.length === 0;
      results.push({
        id: evalCase.id,
        passed,
        detail: passed
          ? `${result.citations.length} citations, ${result.usage.costMicros} micros, ${result.budget.maxTurns} turn / ${result.budget.maxSeconds}s / ${result.budget.maxCostMicros} micros budget`
          : failures.join('; '),
      });
      details.push({
        id: evalCase.id,
        passed,
        status: result.status,
        citations: citationIds,
        costMicros: result.usage.costMicros,
        tokensIn: result.usage.tokensIn,
        tokensOut: result.usage.tokensOut,
        elapsedMs: result.usage.elapsedMs,
        budget: result.budget,
        failures,
      });
    } finally {
      await client.close();
    }
  }

  const failures = results.filter((r) => !r.passed);
  const minCases = 8;
  const ok = failures.length === 0 && active.length >= minCases;

  if (jsonOnly) {
    console.log(
      JSON.stringify(
        {
          suite: 'reference-day',
          ok,
          activeLevel0Cases: active.length,
          minimumRequired: minCases,
          passed: results.length - failures.length,
          failed: failures.length,
          pendingCases: pending.map((p) => ({ id: p.id, level: p.level, pendingReason: p.pendingReason })),
          results,
          details,
        },
        null,
        2,
      ),
    );
  } else {
    console.log('Ledger Desk ambient worker — reference-day level-0 eval report');
    console.log(`Scenario: ${SCENARIO} at the simulated morning of 3 March 2027`);
    console.log(`Active level-0 cases: ${active.length} (minimum ${minCases}); pending later cases: ${pending.length}`);
    console.log('');
    for (const result of results) {
      console.log(`${result.passed ? 'PASS' : 'FAIL'}  ${result.id} — ${result.detail}`);
    }
    console.log('');
    for (const item of pending) {
      console.log(`PENDING  ${item.id} (level ${item.level}) — ${item.pendingReason}`);
    }
    console.log('');
    console.log(
      ok
        ? `All ${active.length} active level-0 cases passed; ${pending.length} later cases remain pending.`
        : `LEVEL-0 EVAL RUN FAILED: ${failures.length} failed, ${active.length} active cases.`,
    );
  }

  if (!ok) process.exitCode = 1;
}

await main();
