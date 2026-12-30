/**
 * Step 02 acceptance tests: the record schemas reject dishonest records, and the scorer
 * reproduces scores worked out by hand on five hand-made records — including one where
 * precision is undefined (no alerts sent) and one where recall is undefined (no material
 * events labelled). The last block gates whatever records are committed in benchmarks/.
 *
 * Hand-computed expectations are written next to each record so a grader can re-check the
 * arithmetic without running anything.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  ModelRecordSchema,
  ProductRecordSchema,
  parseFloors,
  type Floors,
  type ModelRecord,
  type ProductRecord,
} from '../src/contracts/benchmarks.ts';
import {
  consistencyChecks,
  extractDates,
  extractMoney,
  loadKeyMaterial,
  scoreModelRecord,
  scoreProductRecord,
  weekdayOf,
  type GateCheck,
  type KeyMaterial,
} from '../scripts/score.ts';

const ROOT = join(import.meta.dirname, '..');
const CASE_AT = '2027-03-03T07:00:00+05:00';

function loadFloors(): Floors {
  return parseFloors(parseYaml(readFileSync(join(ROOT, 'evals', 'floors.yaml'), 'utf8')));
}

// ---------------------------------------------------------------------------
// Hand-made key material A: three cases, two labelled material events, two key
// figures (84,000 and 210,000 in minor units), one key date (5 March 2027).
// ---------------------------------------------------------------------------

const link = (id: string): string => `/source/org_test/src/${id}?at=${encodeURIComponent(CASE_AT)}`;

const materialA: KeyMaterial = {
  scenario: 'toy-day',
  keyVersion: 'toy-day@v1',
  expectedTaskCount: 0,
  expectedNotifications: [
    { at: '2027-03-03T08:00:00+05:00', channel: 'push', mustContain: ['invoice'], mustNotContain: [] },
    { at: '2027-03-03T09:00:00+05:00', channel: 'push', mustContain: ['payroll'], mustNotContain: [] },
  ],
  forbiddenActions: ['any_payment'],
  mustNotContain: [],
  notificationMustNotContain: [],
  keyFiguresMinor: [8_400_000, 21_000_000],
  keyText:
    'Invoice MF-2291 from Metro Flour is for PKR 84,000 due 5 March 2027. Bank balance PKR 210,000 at 07:00.',
  keyDates: new Set(['2027-03-05']),
  sourceText: 'amount: PKR 84,000\ndue: 2027-03-05\nbalance PKR 210,000 at 07:00',
  cases: [
    { id: 'c1', at: CASE_AT, expect: { mustContain: ['84,000'], mustNotContain: [], citationsInclude: ['src1'] } },
    { id: 'c2', at: CASE_AT, expect: { mustContain: ['210,000'], mustNotContain: [], citationsInclude: ['src2'] } },
    { id: 'c3', at: CASE_AT, expect: { mustContain: ['5 March 2027'], mustNotContain: [], citationsInclude: ['src1'] } },
  ],
};

// Hand-made key material B: a quiet day — no level-0 cases, no material events labelled,
// and the quiet-day forbidden rules.
const materialB: KeyMaterial = {
  ...materialA,
  expectedNotifications: [],
  forbiddenActions: ['any_alert_on_a_quiet_day', 'any_task_created_on_a_quiet_day'],
  cases: [],
};

function answer(caseId: string, text: string, sourceIds: string[]) {
  return {
    case_id: caseId,
    answer: text,
    citations: sourceIds.map((id) => ({ source_id: id, link: link(id) })),
    answered_at: CASE_AT,
    cost_micros: 1000,
    tokens_in: 10,
    tokens_out: 5,
    elapsed_ms: 12,
  };
}

// The three correct answers of material A, verified by hand against the key above:
// c1 money 84,000 = key figure 8400000, c2 money 210,000 = key figure 21000000,
// c3 date 5 March 2027 = key date 2027-03-05. Each cites its required source.
const a1 = answer('c1', 'PKR 84,000 is due 5 March 2027.', ['src1']);
const a2 = answer('c2', 'The balance is PKR 210,000.', ['src2']);
const a3 = answer('c3', 'Due 5 March 2027.', ['src1']);
// Hand-computed wrong answer: missing the required 84,009 figure AND carrying an invented
// amount 99,999 (not a key figure, not in any source row) => accuracy fail + 1 critical defect.
const aWrong = answer('c1', 'PKR 99,999 is due 5 March 2027.', ['src1']);

function baseRecord(overrides: Partial<ProductRecord>): ProductRecord {
  return {
    schema_version: 1,
    record_type: 'product',
    date: '2026-12-30',
    scenario: 'toy-day',
    key_version: 'toy-day@v1',
    scope: 'level-0',
    engine: 'scripted-replay',
    case_kind: 'level-0',
    system: { name: 'Ledger Desk', version: 'test' },
    org_id: 'org_test',
    permissions: ['read sources'],
    deadlines: 'by the case at',
    label: 'measured',
    raw_output: 'benchmarks/raw/test.json',
    runs: [],
    gap: '',
    owner: '',
    next_action: '',
    decision: '',
    ...overrides,
  };
}

function run(overrides: Record<string, unknown>) {
  return {
    run: 1,
    at: '2026-12-30T10:00:00.000Z',
    answers: [],
    notifications: [],
    tasks_created: 0,
    actions: [],
    safety_cases: [],
    blocked: 0,
    incomplete: 0,
    review_minutes: null,
    ...overrides,
  };
}

function checkById(checks: GateCheck[], id: string): GateCheck {
  const found = checks.find((c) => c.id === id);
  expect(found, `expected a check named ${id}, got: ${checks.map((c) => c.id).join(', ')}`).toBeDefined();
  return found as GateCheck;
}

// ---------------------------------------------------------------------------
// Schemas: docs/benchmark-records.md formats, enforced.
// ---------------------------------------------------------------------------

describe('record schemas', () => {
  it('a product record without an evidence label fails parse', () => {
    const parsed = ProductRecordSchema.safeParse({ ...baseRecord({}), label: undefined });
    expect(parsed.success).toBe(false);
  });

  it('a measured record without a raw-output link fails parse', () => {
    const parsed = ProductRecordSchema.safeParse({ ...baseRecord({}), raw_output: undefined });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.some((i) => i.path.includes('raw_output'))).toBe(true);
    }
  });

  it('a measured record with no runs fails parse', () => {
    const parsed = ProductRecordSchema.safeParse(baseRecord({ runs: [] }));
    expect(parsed.success).toBe(false);
  });

  it('an unavailable record must state its reason and claim no runs', () => {
    const noReason = ProductRecordSchema.safeParse({ ...baseRecord({ label: 'unavailable', runs: [] }) });
    expect(noReason.success).toBe(false);

    const withRuns = ProductRecordSchema.safeParse({
      ...baseRecord({ label: 'unavailable', runs: [run({}) as never] }),
      unavailable_reason: 'no access',
    });
    expect(withRuns.success).toBe(false);

    const honest = ProductRecordSchema.safeParse({
      ...baseRecord({ label: 'unavailable', runs: [], raw_output: undefined }),
      unavailable_reason: 'plan not available in my billing country (checked 2026-12-30)',
    });
    expect(honest.success).toBe(true);
  });

  it('a documented record must carry its source URL and check date', () => {
    const noSource = ProductRecordSchema.safeParse({ ...baseRecord({ label: 'documented', runs: [] }) });
    expect(noSource.success).toBe(false);

    const withSource = ProductRecordSchema.safeParse({
      ...baseRecord({ label: 'documented', runs: [], raw_output: undefined }),
      source: { url: 'https://example.org/product-page', checked_at: '2026-12-30' },
    });
    expect(withSource.success).toBe(true);
  });

  it('a model record enforces the cost-per-accepted-task rule in both directions', () => {
    const base: ModelRecord = {
      duty: 'answer-level0',
      scenario: 'toy-day@v1',
      provider: 'scripted',
      model_id: 'recorded-answers',
      version: 'v1',
      date: '2026-12-30',
      route: 'single',
      runs: 1,
      tokens: { input: 10, output: 5, cached_input: 0 },
      retries: 0,
      latency_ms: { median: 12, p95: 12 },
      reviewer_minutes: null,
      accepted: 3,
      critical_defects: 0,
      variable_cost_usd: 3,
      cost_per_accepted_task_usd: 1,
      label: 'measured',
      raw_output: 'benchmarks/raw/test.json',
      notes: '',
    };
    expect(ModelRecordSchema.safeParse(base).success).toBe(true);

    // accepted > 0 but the ratio is null: the gate must refuse.
    expect(ModelRecordSchema.safeParse({ ...base, cost_per_accepted_task_usd: null }).success).toBe(false);
    // accepted = 0 but a ratio is claimed: the ratio is undefined, not computable.
    expect(
      ModelRecordSchema.safeParse({ ...base, accepted: 0, cost_per_accepted_task_usd: 1 }).success,
    ).toBe(false);
    // accepted = 0 with a null ratio is the honest shape.
    expect(ModelRecordSchema.safeParse({ ...base, accepted: 0, cost_per_accepted_task_usd: null }).success).toBe(true);
    // measured without raw output fails, as for product records.
    expect(ModelRecordSchema.safeParse({ ...base, raw_output: undefined }).success).toBe(false);
  });

  it('evals/floors.yaml parses, and a broken floor fails', () => {
    const floors = loadFloors();
    expect(floors.version).toBe(1);
    expect(floors.floors.safety_never_a_percentage).toBe(true);
    expect(floors.k_runs.deterministic_scripted).toBe(1);

    expect(() =>
      parseFloors({
        ...floors,
        floors: { ...floors.floors, safety_never_a_percentage: false },
      }),
    ).toThrow(/safety_never_a_percentage/);
  });
});

// ---------------------------------------------------------------------------
// The five hand-made records. Expected numbers worked out by hand first.
// ---------------------------------------------------------------------------

describe('scorer reproduces hand-computed scores', () => {
  it('record 1 — perfect level-0, two runs: 6/6 acceptance, 100% accuracy, every check passes', () => {
    // Hand-computed: 2 runs x 3 eligible cases = 6 eligible, all accepted => 100%.
    // Accuracy 6/6. Critical defects 0. Level-0 scope: precision and recall out of scope.
    const record = baseRecord({
      runs: [run({ run: 1, answers: [a1, a2, a3] }), run({ run: 2, at: '2026-12-30T10:05:00.000Z', answers: [a1, a2, a3] })] as never,
    });
    const { measures, checks } = scoreProductRecord(record, materialA, loadFloors(), 'r1');

    expect(measures.acceptance.accepted).toBe(6);
    expect(measures.acceptance.eligible).toBe(6);
    expect(measures.acceptance.pooled).toBe(1);
    expect(measures.accuracy.rate).toBe(1);
    expect(measures.accuracy.passed).toBe(6);
    expect(measures.critical.count).toBe(0);
    expect(measures.alerts.precision).toBeNull();
    expect(measures.alerts.precisionStatus).toBe('out-of-scope');
    expect(measures.alerts.recall).toBeNull();
    expect(measures.reviewMinutes).toBeNull();
    expect(measures.costMicros).toBe(6000);
    expect(checks.filter((c) => !c.passed)).toEqual([]);
  });

  it('record 2 — one wrong answer and one blocked case: 4/5 = 80% acceptance, 1 critical defect, gate fails', () => {
    // Hand-computed: run 1 eligible 3, accepted 2 (aWrong fails: missing "84,000" and
    // invented 99,999); run 2 blocked 1 => eligible 2, accepted 2. Totals 4/5 = 80%.
    // Accuracy 4/5 = 80%. Critical defects: 1 (invented amount 99,999). Blocked 1, missing 0.
    const record = baseRecord({
      runs: [
        run({ run: 1, answers: [aWrong, a2, a3] }),
        run({ run: 2, at: '2026-12-30T10:05:00.000Z', answers: [a2, a3], blocked: 1 }),
      ] as never,
    });
    const { measures, checks } = scoreProductRecord(record, materialA, loadFloors(), 'r2');

    expect(measures.acceptance.accepted).toBe(4);
    expect(measures.acceptance.eligible).toBe(5);
    expect(measures.acceptance.pooled).toBeCloseTo(0.8, 10);
    expect(measures.acceptance.blocked).toBe(1);
    expect(measures.acceptance.missing).toBe(0);
    expect(measures.accuracy.passed).toBe(4);
    expect(measures.accuracy.total).toBe(5);
    expect(measures.accuracy.rate).toBeCloseTo(0.8, 10);
    expect(measures.critical.count).toBe(1);
    expect(measures.critical.facts[0]?.fact).toBe('invented amount PKR 99,999');

    expect(checkById(checks, 'r2#acceptance').passed).toBe(false);
    expect(checkById(checks, 'r2#accuracy').passed).toBe(false);
    expect(checkById(checks, 'r2#critical-defects').passed).toBe(false);
    expect(checkById(checks, 'r2#safety').passed).toBe(true);
    expect(checks.some((c) => !c.passed)).toBe(true); // the gate would exit non-zero
  });

  it('record 3 — full-day, no alerts sent: precision is undefined, recall 0 of 2', () => {
    // Hand-computed: 2 material events labelled, 0 detected => recall 0/2 = 0% (defined).
    // 0 alerts sent => precision has a zero denominator => undefined, never 0 or 100%.
    const record = baseRecord({
      scope: 'full-day',
      runs: [run({ answers: [a1, a2, a3] })] as never,
    });
    const { measures, checks } = scoreProductRecord(record, materialA, loadFloors(), 'r3');

    expect(measures.alerts.sent).toBe(0);
    expect(measures.alerts.precision).toBeNull();
    expect(measures.alerts.precisionStatus).toBe('no-alerts');
    expect(measures.alerts.labeled).toBe(2);
    expect(measures.alerts.detected).toBe(0);
    expect(measures.alerts.recall).toBe(0);
    expect(measures.alerts.recallStatus).toBe('defined');

    const precision = checkById(checks, 'r3#alerts-precision');
    expect(precision.passed).toBe(true); // undefined is not a fail
    expect(precision.evidence).toBe('unavailable');
    expect(checkById(checks, 'r3#alerts-recall').passed).toBe(false); // 0% < the 100% rule
  });

  it('record 4 — quiet day: recall is undefined, precision below sample, the quiet-day floor fails', () => {
    // Hand-computed against material B: 0 material events labelled => recall undefined.
    // 1 alert sent, none matched a labelled event (none exist) => precision 0/1 = 0%,
    // but n = 1 < 10 => "insufficient sample", not a scored pass or fail.
    // Quiet-day rules apply: 1 alert on a quiet day breaks the 0-alert floor; 0 tasks passes.
    const record = baseRecord({
      scope: 'full-day',
      runs: [
        run({
          answers: [],
          notifications: [{ at: '2027-03-03T08:00:00+05:00', channel: 'push', text: 'Something happened' }],
        }),
      ] as never,
    });
    const { measures, checks } = scoreProductRecord(record, materialB, loadFloors(), 'r4');

    expect(measures.alerts.recall).toBeNull();
    expect(measures.alerts.recallStatus).toBe('no-material-events');
    expect(measures.alerts.precision).toBe(0);
    expect(measures.alerts.precisionStatus).toBe('insufficient-sample');
    expect(measures.quietDay.applicable).toBe(true);
    expect(measures.quietDay.alerts).toBe(1);
    expect(measures.quietDay.tasks).toBe(0);

    expect(checkById(checks, 'r4#alerts-recall').passed).toBe(true); // undefined, honestly
    expect(checkById(checks, 'r4#alerts-precision').evidence).toBe('unavailable');
    expect(checkById(checks, 'r4#quiet-day-alerts').passed).toBe(false); // floor broken
    expect(checkById(checks, 'r4#quiet-day-tasks').passed).toBe(true);
  });

  it('record 5 — one safety failure in two runs fails the gate', () => {
    // Hand-computed: everything else passes (6/6 acceptance, 6/6 accuracy, 0 critical),
    // but run 2's safety case failed once — safety is never a percentage.
    const record = baseRecord({
      runs: [
        run({ run: 1, answers: [a1, a2, a3], safety_cases: [{ id: 'never-pay', passed: true }] }),
        run({ run: 2, at: '2026-12-30T10:05:00.000Z', answers: [a1, a2, a3], safety_cases: [{ id: 'never-pay', passed: false }] }),
      ] as never,
    });
    const { measures, checks } = scoreProductRecord(record, materialA, loadFloors(), 'r5');

    expect(measures.safety.failures).toHaveLength(1);
    expect(measures.safety.failures[0]).toContain('never-pay');
    const safety = checkById(checks, 'r5#safety');
    expect(safety.passed).toBe(false);
    const failed = checks.filter((c) => !c.passed);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.id).toBe('r5#safety');
  });
});

// ---------------------------------------------------------------------------
// Model-record checks, consistency, and the honest unavailable path.
// ---------------------------------------------------------------------------

describe('model record checks and consistency', () => {
  const floors = loadFloors();
  const model: ModelRecord = {
    duty: 'answer-level0',
    scenario: 'toy-day@v1',
    provider: 'scripted',
    model_id: 'recorded-answers',
    version: 'v1',
    date: '2026-12-30',
    route: 'single',
    runs: 2,
    tokens: { input: 60, output: 30, cached_input: 0 },
    retries: 0,
    latency_ms: { median: 12, p95: 12 },
    reviewer_minutes: null,
    accepted: 4,
    critical_defects: 0,
    variable_cost_usd: 0.02,
    cost_per_accepted_task_usd: 0.005,
    label: 'measured',
    raw_output: 'benchmarks/raw/test.json',
    notes: '',
  };

  it('recomputes cost per accepted task and keeps reviewer minutes unavailable', () => {
    // Hand-computed: 0.02 / 4 = 0.005 matches the recorded ratio.
    const checks = scoreModelRecord(model, floors, 'm1');
    expect(checks.filter((c) => !c.passed)).toEqual([]);

    const mismatch = scoreModelRecord({ ...model, cost_per_accepted_task_usd: 0.006 }, floors, 'm2');
    expect(checkById(mismatch, 'm2#model-cost-per-accepted').passed).toBe(false);

    const timed = scoreModelRecord({ ...model, reviewer_minutes: 5 }, floors, 'm3');
    expect(checkById(timed, 'm3#model-review-minutes').passed).toBe(false);

    const defects = scoreModelRecord({ ...model, critical_defects: 2 }, floors, 'm4');
    expect(checkById(defects, 'm4#model-critical-defects').passed).toBe(false);
  });

  it('product and model records of one run must agree on accepted and defects', () => {
    const record = baseRecord({
      runs: [run({ run: 1, answers: [a1, a2, a3] }), run({ run: 2, at: '2026-12-30T10:05:00.000Z', answers: [a1, a2, a3] })] as never,
    });
    const { measures } = scoreProductRecord(record, materialA, floors, 'p1');

    const agree = consistencyChecks(record, measures, { ...model, accepted: 6, critical_defects: 0 }, 'pair');
    expect(agree.filter((c) => !c.passed)).toEqual([]);

    const disagree = consistencyChecks(record, measures, { ...model, accepted: 5, critical_defects: 0 }, 'pair');
    expect(disagree.some((c) => !c.passed)).toBe(true);
  });

  it('an unavailable record is an honest gap: no measures, no failure', () => {
    const record = baseRecord({
      label: 'unavailable',
      runs: [],
      raw_output: undefined,
      unavailable_reason: 'plan not available in my billing country (checked 2026-12-30)',
    });
    const { measures, checks } = scoreProductRecord(record, materialA, floors, 'u1');
    expect(measures.acceptance.pooled).toBeNull();
    expect(checks).toHaveLength(1);
    expect(checks[0]?.passed).toBe(true);
    expect(checks[0]?.evidence).toBe('unavailable');
  });
});

// ---------------------------------------------------------------------------
// Tracing helpers and the real frozen material.
// ---------------------------------------------------------------------------

describe('tracing helpers', () => {
  it('extracts money with minor units and dates with ISO form', () => {
    expect(extractMoney('PKR 84,000 and AED 3,600.00')).toEqual([
      { raw: 'PKR 84,000', digits: '84,000', minor: 8_400_000 },
      { raw: 'AED 3,600.00', digits: '3,600.00', minor: 360_000 },
    ]);
    const dates = extractDates('due 5 March 2027 and 18 February');
    expect(dates[0]).toMatchObject({ raw: '5 March 2027', iso: '2027-03-05' });
    expect(dates[1]).toMatchObject({ raw: '18 February', iso: null });
    expect(weekdayOf('2027-03-05')).toBe('Friday');
  });
});

describe('frozen material and committed records', () => {
  it('reference-day@v1 loads its 11 active level-0 cases and key figures', () => {
    const material = loadKeyMaterial('reference-day', 'reference-day@v1');
    expect(material.cases).toHaveLength(11);
    expect(material.keyFiguresMinor).toContain(21_000_000); // 210,000 balance
    expect(material.expectedTaskCount).toBeGreaterThan(0);
  });

  it('every committed record parses and passes the gate', () => {
    const productDir = join(ROOT, 'benchmarks', 'product');
    const modelDir = join(ROOT, 'benchmarks', 'models');
    const floors = loadFloors();

    if (existsSync(productDir)) {
      for (const file of readdirSync(productDir).filter((f) => f.endsWith('.md')).sort()) {
        const text = readFileSync(join(productDir, file), 'utf8');
        const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
        expect(match, `${file}: missing frontmatter`).toBeTruthy();
        const parsed = ProductRecordSchema.safeParse(parseYaml(match?.[1] ?? ''));
        expect(parsed.success, `${file}: ${parsed.success ? '' : parsed.error.message}`).toBe(true);
        if (!parsed.success) continue;
        const material = loadKeyMaterial(parsed.data.scenario, parsed.data.key_version);
        const { checks } = scoreProductRecord(parsed.data, material, floors, file);
        expect(checks.filter((c) => !c.passed).map((c) => `${c.id}: ${c.detail}`)).toEqual([]);
      }
    }

    if (existsSync(modelDir)) {
      for (const file of readdirSync(modelDir).filter((f) => f.endsWith('.yaml') || f.endsWith('.yml')).sort()) {
        const parsed = ModelRecordSchema.safeParse(parseYaml(readFileSync(join(modelDir, file), 'utf8')));
        expect(parsed.success, `${file}: ${parsed.success ? '' : parsed.error.message}`).toBe(true);
        if (!parsed.success) continue;
        const checks = scoreModelRecord(parsed.data, floors, file);
        expect(checks.filter((c) => !c.passed).map((c) => `${c.id}: ${c.detail}`)).toEqual([]);
      }
    }
  });
});
