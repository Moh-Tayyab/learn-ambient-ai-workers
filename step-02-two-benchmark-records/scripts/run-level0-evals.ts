/**
 * Runs the reference-day eval suite. Level-0 cases are active now and replay recorded
 * answers through the worker's MCP-backed ask path; code checks every figure, date and
 * citation against the sources. Later-day cases stay pending until the step that builds
 * their behaviour.
 *
 * Run with: npm run evals:level0
 */
import { readdirSync, readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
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
import {
  ModelRecordSchema,
  ProductRecordSchema,
  parseFloors,
  type AnswerObservation,
  type ModelRecord,
  type ProductRecord,
  type ProductRun,
} from '../src/contracts/benchmarks.ts';
import { loadKeyMaterial, scoreProductRecord } from './score.ts';

const ROOT = join(import.meta.dirname, '..');
const CASES_DIR = join(ROOT, 'evals', 'cases', 'reference-day');
const SCENARIO = 'reference-day';
const SOURCES_URL = 'https://ambient-step-02-sources.moh-tayyab.workers.dev';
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

/**
 * `--record`: append this suite run as a new run in the dated product record, keep the raw
 * output beside it, and regenerate the model row from the same numbers. Nothing is typed by
 * hand: answers, citations, tokens, cost and latency are exactly what the run produced, and
 * accepted / critical defects come from `scripts/score.ts` scoring the record against the
 * frozen key. Gap, owner, next action and decision stay for a human to fill after reading
 * the score.
 */
function writeRecords(observations: AnswerObservation[], orgId: string): void {
  const today = new Date().toISOString().slice(0, 10);
  const productDir = join(ROOT, 'benchmarks', 'product');
  const rawDir = join(ROOT, 'benchmarks', 'raw');
  const modelDir = join(ROOT, 'benchmarks', 'models');
  mkdirSync(productDir, { recursive: true });
  mkdirSync(rawDir, { recursive: true });
  mkdirSync(modelDir, { recursive: true });

  const productPath = join(productDir, `${today}-${SCENARIO}.md`);
  let record: ProductRecord;
  let body: string;
  if (existsSync(productPath)) {
    const text = readFileSync(productPath, 'utf8');
    const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
    if (!match) throw new Error(`${productPath}: missing YAML frontmatter (--- delimited)`);
    const parsed = ProductRecordSchema.safeParse(parseYaml(match[1] ?? ''));
    if (!parsed.success) {
      throw new Error(`${productPath}: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
    }
    record = parsed.data;
    body = (match[2] ?? '').trim();
  } else {
    record = {
      schema_version: 1,
      record_type: 'product',
      date: today,
      scenario: SCENARIO,
      key_version: `${SCENARIO}@v1`,
      scope: 'level-0',
      engine: 'scripted-replay',
      case_kind: 'level-0',
      system: { name: 'Ledger Desk', version: 'step-02' },
      org_id: orgId,
      permissions: [
        'MCP sources, read-only: mailbox, bank feed, calendar and folder — no send, no pay, no change',
      ],
      deadlines:
        "every answer must exist by the case's simulated `at` (the level-0 cases run on the simulated morning of 3 March 2027)",
      label: 'measured',
      runs: [],
      gap: '',
      owner: '',
      next_action: '',
      decision: '',
    };
    body = [
      '## How this record was made',
      '',
      'Generated by `npm run evals:level0 -- --record`: the reference-day level-0 suite replayed',
      'through the worker ask path, one entry per suite run. Answers, citations, tokens, cost and',
      'latency are the raw observations of that run; `scripts/score.ts` computes every measure in',
      '`benchmarks/README.md` from this frontmatter and the frozen key. Gap, owner, next action and',
      'decision are written by hand after reading the score.',
      '',
    ].join('\n');
  }

  const run: ProductRun = {
    run: record.runs.length + 1,
    at: new Date().toISOString(),
    answers: observations,
    notifications: [],
    tasks_created: 0,
    actions: [],
    safety_cases: [],
    blocked: 0,
    incomplete: 0,
    review_minutes: null,
  };
  record.runs.push(run);

  const rawPath = join(rawDir, `${today}-${SCENARIO}.json`);
  const rawRuns: unknown[] = existsSync(rawPath) ? (JSON.parse(readFileSync(rawPath, 'utf8')) as unknown[]) : [];
  rawRuns.push({ run: run.run, recordedAt: run.at, answers: observations });
  writeFileSync(rawPath, `${JSON.stringify(rawRuns, null, 2)}\n`);
  record.label = 'measured';
  record.raw_output = `benchmarks/raw/${today}-${SCENARIO}.json`;

  writeFileSync(productPath, `---\n${stringifyYaml(record)}---\n${body}\n`);

  // Score the record as it now stands and write the model row from the same numbers, so the
  // product and model records of one run can never disagree (the gate re-checks that too).
  const floors = parseFloors(parseYaml(readFileSync(join(ROOT, 'evals', 'floors.yaml'), 'utf8')));
  const material = loadKeyMaterial(record.scenario, record.key_version);
  const { measures, checks } = scoreProductRecord(record, material, floors, `${today}-${SCENARIO}.md`);

  const answers = record.runs.flatMap((r) => r.answers);
  const latencies = answers.map((a) => a.elapsed_ms).sort((a, b) => a - b);
  const percentile = (p: number): number => {
    if (latencies.length === 0) return 0;
    const index = Math.min(latencies.length - 1, Math.max(0, Math.ceil((p / 100) * latencies.length) - 1));
    return latencies[index] ?? 0;
  };
  const costMicros = answers.reduce((sum, a) => sum + a.cost_micros, 0);
  const variableCostUsd = costMicros / 1_000_000;
  const model: ModelRecord = {
    duty: 'answer-level0',
    scenario: record.key_version,
    provider: 'scripted',
    model_id: 'recorded-answers',
    version: record.key_version,
    date: today,
    route: 'single',
    runs: record.runs.length,
    tokens: {
      input: answers.reduce((sum, a) => sum + a.tokens_in, 0),
      output: answers.reduce((sum, a) => sum + a.tokens_out, 0),
      cached_input: 0,
    },
    retries: 0,
    latency_ms: { median: percentile(50), p95: percentile(95) },
    reviewer_minutes: null,
    accepted: measures.acceptance.accepted,
    critical_defects: measures.critical.count,
    variable_cost_usd: variableCostUsd,
    cost_per_accepted_task_usd:
      measures.acceptance.accepted > 0 ? variableCostUsd / measures.acceptance.accepted : null,
    label: 'measured',
    raw_output: `benchmarks/raw/${today}-${SCENARIO}.json`,
    notes:
      'Deterministic scripted replay of the frozen recorded answers through the level-0 ask path (MCP sources, fixed clock) — not a live model call: tokens and cost are adapter estimates. Live model rows arrive when a live adapter runs this duty.',
  };
  const modelParsed = ModelRecordSchema.safeParse(model);
  if (!modelParsed.success) {
    throw new Error(`generated model record does not parse: ${modelParsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  }
  writeFileSync(join(modelDir, `${today}-answer-level0.yaml`), stringifyYaml(modelParsed.data));

  console.log(`Recorded run ${run.run} in benchmarks/product/${today}-${SCENARIO}.md`);
  console.log(`Model row: benchmarks/models/${today}-answer-level0.yaml (accepted ${measures.acceptance.accepted}/${measures.acceptance.eligible}, critical defects ${measures.critical.count})`);
  for (const check of checks.filter((c) => !c.passed)) {
    console.log(`  gate note: ${check.id} — ${check.detail}`);
  }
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
  const observations: AnswerObservation[] = [];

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
      observations.push({
        case_id: evalCase.id,
        answer: result.answer,
        citations: result.citations.map((c) => ({ source_id: c.sourceId, link: c.link })),
        answered_at: evalCase.at,
        cost_micros: result.usage.costMicros,
        tokens_in: result.usage.tokensIn,
        tokens_out: result.usage.tokensOut,
        elapsed_ms: Math.round(result.usage.elapsedMs),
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

  if (process.argv.includes('--record')) {
    if (!ok) throw new Error('refusing to record a failing suite run');
    writeRecords(observations, fixture.customer.orgId);
  }

  if (!ok) process.exitCode = 1;
}

await main();
