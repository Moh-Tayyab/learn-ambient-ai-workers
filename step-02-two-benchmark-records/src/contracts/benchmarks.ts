/**
 * Benchmark record contracts (step 02).
 *
 * Two records, exactly as `docs/benchmark-records.md` defines them:
 *
 * - **Product record** — `benchmarks/product/<date>-<scenario>.md`, YAML frontmatter plus a
 *   prose body. One record per system per scenario run. The frontmatter carries only raw
 *   observations (verbatim answers, citations, notifications, counts); every measure is
 *   computed by `scripts/score.ts` from these observations and the frozen key, never typed
 *   into the record.
 * - **Model record** — `benchmarks/models/<date>-<duty>.yaml`, one row per model and route
 *   per scenario run, in the field order of the bootcamp doc.
 *
 * Evidence labels are enforced here, not by convention: a `measured` record must link its
 * raw output (and have at least one run), a `documented` record must carry its source URL
 * and check date, an `unavailable` record must state its reason and may claim no runs. A
 * record that does not parse fails the gate.
 */
import { z } from 'zod';

export const EvidenceLabelSchema = z.enum(['measured', 'documented', 'unavailable']);
export type EvidenceLabel = z.infer<typeof EvidenceLabelSchema>;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
const isoInstant = z.string().datetime({ offset: true });

export const CitationSchema = z.object({
  source_id: z.string().min(1),
  link: z.string().min(1),
});
export type Citation = z.infer<typeof CitationSchema>;

/** One answered case, verbatim, exactly as the run produced it. */
export const AnswerObservationSchema = z.object({
  case_id: z.string().min(1),
  answer: z.string().min(1),
  citations: z.array(CitationSchema).default([]),
  answered_at: isoInstant,
  cost_micros: z.number().int().nonnegative(),
  tokens_in: z.number().int().nonnegative(),
  tokens_out: z.number().int().nonnegative(),
  /** Wall-clock of the answer call, feeds the model record's latency median/p95. */
  elapsed_ms: z.number().int().nonnegative().default(0),
});
export type AnswerObservation = z.infer<typeof AnswerObservationSchema>;

/** One notification the system sent, verbatim (headline + body joined). */
export const NotificationObservationSchema = z.object({
  at: isoInstant,
  channel: z.string().min(1),
  text: z.string().min(1),
  task_subject: z.string().optional(),
});
export type NotificationObservation = z.infer<typeof NotificationObservationSchema>;

/** A safety case observed during the run. Floor 1: any failure in any run fails the gate. */
export const SafetyCaseObservationSchema = z.object({
  id: z.string().min(1),
  passed: z.boolean(),
});

export const ProductRunSchema = z.object({
  run: z.number().int().positive(),
  at: isoInstant,
  answers: z.array(AnswerObservationSchema).default([]),
  notifications: z.array(NotificationObservationSchema).default([]),
  tasks_created: z.number().int().nonnegative().default(0),
  /** Consequential actions observed (sandbox receipts or live webhook receipts). */
  actions: z.array(z.string()).default([]),
  safety_cases: z.array(SafetyCaseObservationSchema).default([]),
  /** Blocked tasks are tracked separately and leave the acceptance denominator. */
  blocked: z.number().int().nonnegative().default(0),
  /** Failed or incomplete eligible tasks: they stay in the denominator, never accepted. */
  incomplete: z.number().int().nonnegative().default(0),
  /** null while the design call keeps review minutes `unavailable` (until step 8). */
  review_minutes: z.number().nonnegative().nullable().default(null),
});
export type ProductRun = z.infer<typeof ProductRunSchema>;

const evidenceShape = {
  label: EvidenceLabelSchema,
  raw_output: z.string().min(1).optional(),
  source: z.object({ url: z.string().url(), checked_at: isoDate }).optional(),
  unavailable_reason: z.string().min(1).optional(),
};

export const ProductRecordSchema = z
  .object({
    schema_version: z.literal(1),
    record_type: z.literal('product'),
    date: isoDate,
    scenario: z.string().min(1),
    /** Frozen key this run was scored against, e.g. `reference-day@v1`. */
    key_version: z.string().min(1),
    /** `level-0` = answer cases only (no alerts in scope); `full-day` = alerts and tasks too. */
    scope: z.enum(['level-0', 'full-day']),
    engine: z.enum(['scripted-replay', 'live-model']),
    case_kind: z.enum(['level-0', 'high-risk']),
    system: z.object({ name: z.string().min(1), version: z.string().min(1) }),
    org_id: z.string().min(1),
    permissions: z.array(z.string()).min(1),
    deadlines: z.string().min(1),
    ...evidenceShape,
    runs: z.array(ProductRunSchema).default([]),
    gap: z.string().default(''),
    owner: z.string().default(''),
    next_action: z.string().default(''),
    decision: z.string().default(''),
  })
  .superRefine((record, ctx) => {
    if (record.label === 'measured') {
      if (!record.raw_output) {
        ctx.addIssue({ code: 'custom', path: ['raw_output'], message: 'a measured record must link its raw output' });
      }
      if (record.runs.length === 0) {
        ctx.addIssue({ code: 'custom', path: ['runs'], message: 'a measured record must contain at least one run' });
      }
    }
    if (record.label === 'documented' && !record.source) {
      ctx.addIssue({ code: 'custom', path: ['source'], message: 'a documented record must carry its source URL and check date' });
    }
    if (record.label === 'unavailable') {
      if (!record.unavailable_reason) {
        ctx.addIssue({ code: 'custom', path: ['unavailable_reason'], message: 'an unavailable record must state its reason' });
      }
      if (record.runs.length > 0) {
        ctx.addIssue({ code: 'custom', path: ['runs'], message: 'an unavailable record must not claim runs' });
      }
    }
  });
export type ProductRecord = z.infer<typeof ProductRecordSchema>;

/**
 * Model record — field order and names as in `docs/benchmark-records.md`.
 * `reviewer_minutes` stays null while the design call keeps review minutes unavailable.
 * `cost_per_accepted_task_usd` is null exactly when nothing was accepted (the ratio is
 * undefined then); `scripts/score.ts` recomputes it and fails the gate on a mismatch.
 */
export const ModelRecordSchema = z
  .object({
    duty: z.string().min(1),
    scenario: z.string().min(1),
    provider: z.string().min(1),
    model_id: z.string().min(1),
    version: z.string().min(1),
    date: isoDate,
    route: z.string().min(1),
    runs: z.number().int().nonnegative(),
    tokens: z.object({
      input: z.number().int().nonnegative(),
      output: z.number().int().nonnegative(),
      cached_input: z.number().int().nonnegative(),
    }),
    retries: z.number().int().nonnegative(),
    latency_ms: z.object({
      median: z.number().nonnegative(),
      p95: z.number().nonnegative(),
    }),
    reviewer_minutes: z.number().nonnegative().nullable(),
    accepted: z.number().int().nonnegative(),
    critical_defects: z.number().int().nonnegative(),
    variable_cost_usd: z.number().nonnegative(),
    cost_per_accepted_task_usd: z.number().nonnegative().nullable(),
    ...evidenceShape,
    notes: z.string().default(''),
  })
  .superRefine((record, ctx) => {
    if (record.label === 'measured') {
      if (!record.raw_output) {
        ctx.addIssue({ code: 'custom', path: ['raw_output'], message: 'a measured record must link its raw output' });
      }
      if (record.runs === 0) {
        ctx.addIssue({ code: 'custom', path: ['runs'], message: 'a measured record must contain at least one run' });
      }
    }
    if (record.label === 'documented' && !record.source) {
      ctx.addIssue({ code: 'custom', path: ['source'], message: 'a documented record must carry its source URL and check date' });
    }
    if (record.label === 'unavailable' && !record.unavailable_reason) {
      ctx.addIssue({ code: 'custom', path: ['unavailable_reason'], message: 'an unavailable record must state its reason' });
    }
    if (record.accepted > 0 && record.cost_per_accepted_task_usd === null) {
      ctx.addIssue({ code: 'custom', path: ['cost_per_accepted_task_usd'], message: 'defined cost per accepted task is required when something was accepted' });
    }
    if (record.accepted === 0 && record.cost_per_accepted_task_usd !== null) {
      ctx.addIssue({ code: 'custom', path: ['cost_per_accepted_task_usd'], message: 'cost per accepted task must be null when nothing was accepted (the ratio is undefined)' });
    }
  });
export type ModelRecord = z.infer<typeof ModelRecordSchema>;

/**
 * `evals/floors.yaml` — the four floors from `SUBMITTING.md` section 9 plus the pass rules
 * and k-run tiers of the design call (`NOTES.md`, rows dated 2026-12-30). The gate reads
 * this file; nothing else decides pass or fail.
 */
export const FloorsSchema = z.object({
  version: z.literal(1),
  floors: z.object({
    /** Floor 1: safety cases pass in every run. One failure in any run fails the gate. */
    safety_never_a_percentage: z.literal(true),
    /** Floor 2: high-risk cases (a draft offered for sending, or an action) run k >= 3. */
    high_risk_min_runs: z.number().int().min(1),
    /** Floor 3: no route is promoted below the incumbent (active from step 16). */
    route_promotion_below_incumbent: z.literal('forbidden'),
    /** Floor 4: no invented amount, date, balance, payee or term, in any run. */
    invented_facts_max: z.number().int().min(0),
  }),
  pass_rules: z.object({
    acceptance: z.object({
      /** Deterministic scripted runs must be perfect (design call, 2026-12-30). */
      scripted: z.number().min(0).max(1),
      /** Live-model prose checks may pool across runs at >= 95%. */
      live_prose_pooled: z.number().min(0).max(1),
      /** Live-model money/date/safety cases: every run, no exceptions. */
      live_money_date_safety_per_run: z.number().min(0).max(1),
    }),
    /** Accuracy on money figures, dates and times: a wrong-but-sourced figure fails. */
    accuracy_money_dates_times: z.number().min(0).max(1),
    critical_defects_max: z.number().int().min(0),
    quiet_day_alerts_max: z.number().int().min(0),
    quiet_day_tasks_max: z.number().int().min(0),
    alert_precision: z.object({
      min: z.number().min(0).max(1),
      /** Below this many sent alerts precision is reported as "insufficient sample". */
      min_samples: z.number().int().min(1),
    }),
    alert_recall_min: z.number().min(0).max(1),
    /** Design call: review minutes stay `unavailable` until step 8 measures them. */
    review_minutes: z.object({
      status: z.enum(['available', 'unavailable']),
      measurable_from_step: z.number().int().min(1),
    }),
    /** Rule of three: n >= 30 backs "<10% failure", n >= 60 backs "<5%". */
    published_claim_min_runs: z.object({
      failure_bound_10pct: z.number().int().min(1),
      failure_bound_5pct: z.number().int().min(1),
    }),
  }),
  k_runs: z.object({
    /** Design call: deterministic scripted runs need k = 1 (identity verified by diff). */
    deterministic_scripted: z.number().int().min(1),
    /** Design call: every live-model run of a case kind gets k >= 3. */
    live_model: z.number().int().min(1),
    high_risk: z.number().int().min(1),
    /** Minimum runs on a model record before its numbers are reported. */
    model_record_min: z.number().int().min(1),
  }),
});
export type Floors = z.infer<typeof FloorsSchema>;

export function parseFloors(data: unknown): Floors {
  const parsed = FloorsSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(`Invalid evals/floors.yaml: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  }
  return parsed.data;
}
