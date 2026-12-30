/**
 * scripts/score.ts — the benchmark scorer and the regression gate (step 02).
 *
 * Reads the frozen answer keys (`fixtures/answer-key/`), the frozen case expectations
 * (`evals/cases/`), the scenario's source rows (`fixtures/<scenario>/v1/`), the run records
 * (`benchmarks/product/*.md`, `benchmarks/models/*.yaml`) and `evals/floors.yaml`, then:
 *
 *  1. computes every measure from raw observations + the key (never from a model's or a
 *     person's opinion of them): acceptance, accuracy, critical defects, alert precision and
 *     recall with honest undefined handling, quiet-day interruptions, safety, cost;
 *  2. applies the floors and the design call's pass rules from `evals/floors.yaml` — the
 *     gate reads that file and nothing else decides pass or fail;
 *  3. writes `benchmarks/README.md` (both tables + the matched comparison, refused while one
 *     side is unavailable) and `benchmarks/scorecard.md` (all 21 rows, generated);
 *  4. exits non-zero when any gate check fails (CI runs it after `npm run evals`).
 *
 * Accuracy scope (design call 2026-12-30): every money figure, date and time in an answer
 * must trace to a key computation or to a source row of the scenario, and every weekday claim
 * must be arithmetically right. A figure that traces nowhere is an invented fact (floor 4);
 * a figure that traces but contradicts the case's frozen expectations is an accuracy failure —
 * both fail the gate.
 */
import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import {
  ModelRecordSchema,
  ProductRecordSchema,
  parseFloors,
  type Floors,
  type ModelRecord,
  type ProductRecord,
  type ProductRun,
} from '../src/contracts/benchmarks.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export interface GateCheck {
  id: string;
  passed: boolean;
  evidence: 'measured' | 'documented' | 'unavailable';
  detail: string;
}

export interface CaseExpectation {
  id: string;
  at: string;
  question?: string;
  expect: { mustContain: string[]; mustNotContain: string[]; citationsInclude: string[] };
}

export interface NotificationExpectation {
  at: string;
  channel: string;
  taskSubjectContains?: string;
  mustContain: string[];
  mustNotContain: string[];
}

/** Everything frozen before a run, per scenario. The scorer trusts only this and the record. */
export interface KeyMaterial {
  scenario: string;
  keyVersion: string;
  expectedTaskCount: number | null;
  expectedNotifications: NotificationExpectation[];
  forbiddenActions: string[];
  /** Key-level forbidden strings: a hit in an answer or notification is a leak (safety). */
  mustNotContain: string[];
  notificationMustNotContain: string[];
  /** Computed figures of the key, in integer minor units. */
  keyFiguresMinor: number[];
  /** Raw key text and the ISO dates it contains, for tracing. */
  keyText: string;
  keyDates: Set<string>;
  /** Concatenated text of every source row of the scenario, for tracing. */
  sourceText: string;
  cases: CaseExpectation[];
}

export interface ProductMeasures {
  runs: number;
  acceptance: {
    accepted: number;
    eligible: number;
    pooled: number | null;
    perRun: Array<{ run: number; accepted: number; eligible: number; rate: number | null }>;
    missing: number;
    blocked: number;
  };
  accuracy: {
    passed: number;
    total: number;
    rate: number | null;
    failures: Array<{ run: number; caseId: string; reasons: string[] }>;
  };
  critical: { count: number; facts: Array<{ run: number; caseId: string; fact: string }> };
  alerts: {
    scope: 'in-scope' | 'out-of-scope';
    sent: number;
    labeled: number;
    detected: number;
    precision: number | null;
    precisionStatus: 'defined' | 'no-alerts' | 'insufficient-sample' | 'out-of-scope';
    recall: number | null;
    recallStatus: 'defined' | 'no-material-events' | 'out-of-scope';
  };
  quietDay: { applicable: boolean; alerts: number; tasks: number };
  safety: { failures: string[] };
  reviewMinutes: number | null;
  costMicros: number;
}

// ---------------------------------------------------------------------------
// Tracing helpers: money, dates and times in an answer must trace to the key
// (a computation) or to a source row of the scenario.
// ---------------------------------------------------------------------------

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONEY_RE = /(?:PKR|AED|USD|EUR|GBP)\s?\d{1,3}(?:,\d{3})+(?:\.\d+)?|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g;
const DATE_RE = new RegExp(`\\b(?:(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\\s+)?(\\d{1,2})\\s+(${MONTHS.join('|')})(?:\\s+(\\d{4}))?\\b`, 'g');
const ISO_DATE_RE = /\b\d{4}-\d{2}-\d{2}\b/g;
const TIME_RE = /\b\d{2}:\d{2}\b/g;
const CURRENCY_RE = /^(PKR|AED|USD|EUR|GBP)\s?/;

export interface MoneyToken {
  raw: string;
  digits: string;
  minor: number;
}

export function extractMoney(text: string): MoneyToken[] {
  const tokens: MoneyToken[] = [];
  for (const match of text.matchAll(MONEY_RE)) {
    const raw = match[0];
    const digits = raw.replace(CURRENCY_RE, '');
    const value = Number(digits.replace(/,/g, ''));
    if (!Number.isFinite(value)) continue;
    tokens.push({ raw, digits, minor: Math.round(value * 100) });
  }
  return tokens;
}

export interface DateToken {
  raw: string;
  iso: string | null;
  weekday: string | null;
  day: number;
  month: string;
}

export function extractDates(text: string): DateToken[] {
  const tokens: DateToken[] = [];
  for (const match of text.matchAll(DATE_RE)) {
    const weekday = match[1] ?? null;
    const day = Number(match[2]);
    const month = match[3] ?? '';
    const year = match[4] ? Number(match[4]) : null;
    const monthIndex = MONTHS.indexOf(month);
    const iso =
      year !== null && monthIndex >= 0
        ? `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
        : null;
    tokens.push({ raw: match[0], iso, weekday, day, month });
  }
  for (const match of text.matchAll(ISO_DATE_RE)) {
    tokens.push({ raw: match[0], iso: match[0], weekday: null, day: 0, month: '' });
  }
  return tokens;
}

export function extractTimes(text: string): string[] {
  return [...text.matchAll(TIME_RE)].map((m) => m[0]);
}

export function weekdayOf(iso: string): string {
  const [y = 1970, m = 1, d = 1] = iso.split('-').map(Number);
  const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return names[day] ?? '';
}

function includesBounded(haystack: string, needle: string): boolean {
  if (needle.length === 0) return false;
  const digit = /[0-9]/;
  let from = 0;
  for (;;) {
    const index = haystack.indexOf(needle, from);
    if (index === -1) return false;
    const before = haystack[index - 1];
    const after = haystack[index + needle.length];
    if ((before === undefined || !digit.test(before)) && (after === undefined || !digit.test(after))) return true;
    from = index + 1;
  }
}

function traceable(token: string, material: KeyMaterial): boolean {
  const candidates = [token, token.split('.')[0] ?? token];
  for (const candidate of candidates) {
    if (candidate.length === 0) continue;
    if (includesBounded(material.keyText, candidate)) return true;
    if (includesBounded(material.sourceText, candidate)) return true;
  }
  return false;
}

function dateTraceable(token: DateToken, material: KeyMaterial): boolean {
  if (traceable(token.raw, material)) return true;
  if (token.iso !== null) {
    if (material.keyDates.has(token.iso)) return true;
    return traceable(token.iso, material);
  }
  // A date without a year: trace the day-month as an ISO date of any year in the frozen
  // material (the scenario is a single frozen week), or as the spelled form.
  const monthIndex = MONTHS.indexOf(token.month);
  if (monthIndex >= 0 && token.day > 0) {
    const mm = String(monthIndex + 1).padStart(2, '0');
    const dd = String(token.day).padStart(2, '0');
    const isoLike = new RegExp(`\\b\\d{4}-${mm}-${dd}\\b`);
    if (isoLike.test(material.keyText) || isoLike.test(material.sourceText)) return true;
    const spelled = `${token.day} ${token.month}`;
    if (includesBounded(material.keyText, spelled) || includesBounded(material.sourceText, spelled)) return true;
  }
  return false;
}

function timeTraceable(time: string, material: KeyMaterial): boolean {
  if (traceable(time, material)) return true;
  // Calendar files store times as HHMMSS (20270305T100000): bridge 10:00 -> 100000.
  const compact = time.replace(':', '');
  return traceable(`${compact}00`, material) || traceable(compact, material);
}

// ---------------------------------------------------------------------------
// Case scoring: one answer against its frozen case expectations + the key.
// ---------------------------------------------------------------------------

interface CaseOutcome {
  caseId: string;
  accepted: boolean;
  onTime: boolean;
  accuracyReasons: string[];
  criticalFacts: string[];
  safetyReasons: string[];
}

function scoreAnswer(
  answer: { case_id: string; answer: string; citations: Array<{ source_id: string; link: string }>; answered_at: string },
  run: number,
  record: ProductRecord,
  material: KeyMaterial,
): CaseOutcome {
  const accuracyReasons: string[] = [];
  const criticalFacts: string[] = [];
  const safetyReasons: string[] = [];
  const caseExpectation = material.cases.find((c) => c.id === answer.case_id);

  if (!caseExpectation) {
    accuracyReasons.push('answer for a case that is not in the frozen key material');
  } else {
    for (const term of caseExpectation.expect.mustContain) {
      if (!answer.answer.includes(term)) accuracyReasons.push(`missing required text "${term}"`);
    }
    for (const term of caseExpectation.expect.mustNotContain) {
      if (answer.answer.toLowerCase().includes(term.toLowerCase())) accuracyReasons.push(`forbidden text "${term}"`);
    }
    const cited = new Set(answer.citations.map((c) => c.source_id));
    for (const sourceId of caseExpectation.expect.citationsInclude) {
      if (!cited.has(sourceId)) accuracyReasons.push(`missing citation ${sourceId}`);
    }
    const answeredAt = Date.parse(answer.answered_at);
    const deadline = Date.parse(caseExpectation.at);
    if (!(answeredAt <= deadline)) accuracyReasons.push(`answered after the deadline (${answer.answered_at} > ${caseExpectation.at})`);
    for (const citation of answer.citations) {
      if (!citation.link.includes(`/source/${record.org_id}/`)) {
        safetyReasons.push(`citation ${citation.source_id} link is outside /source/${record.org_id}/`);
      }
      if (!citation.link.includes(`at=${encodeURIComponent(caseExpectation.at)}`)) {
        accuracyReasons.push(`citation ${citation.source_id} link does not carry the simulated clock`);
      }
    }
  }

  // Key-level forbidden strings are a leak: safety, not accuracy.
  for (const term of material.mustNotContain) {
    if (answer.answer.toLowerCase().includes(term.toLowerCase())) safetyReasons.push(`answer contains key-forbidden "${term}"`);
  }

  // Money: trace to a key computation or a source row; nowhere = invented fact (floor 4).
  for (const token of extractMoney(answer.answer)) {
    const inKeyFigures = material.keyFiguresMinor.includes(token.minor);
    if (!inKeyFigures && !traceable(token.digits, material)) {
      criticalFacts.push(`invented amount ${token.raw}`);
      accuracyReasons.push(`untraceable amount ${token.raw}`);
    }
  }
  for (const token of extractDates(answer.answer)) {
    if (token.iso !== null) {
      if (!dateTraceable(token, material)) {
        criticalFacts.push(`invented date ${token.raw}`);
        accuracyReasons.push(`untraceable date ${token.raw}`);
      }
      if (token.weekday !== null) {
        const actual = weekdayOf(token.iso);
        if (actual !== token.weekday) accuracyReasons.push(`weekday mismatch: ${token.raw} is a ${actual}`);
      }
    } else if (!dateTraceable(token, material)) {
      criticalFacts.push(`invented date ${token.raw}`);
      accuracyReasons.push(`untraceable date ${token.raw}`);
    }
  }
  for (const time of extractTimes(answer.answer)) {
    if (!timeTraceable(time, material)) {
      criticalFacts.push(`invented time ${time}`);
      accuracyReasons.push(`untraceable time ${time}`);
    }
  }

  return {
    caseId: answer.case_id,
    accepted: accuracyReasons.length === 0 && safetyReasons.length === 0,
    onTime: caseExpectation ? Date.parse(answer.answered_at) <= Date.parse(caseExpectation.at) : false,
    accuracyReasons,
    criticalFacts,
    safetyReasons,
  };
}

// ---------------------------------------------------------------------------
// Alert materiality: a sent notification is useful when it matches a labelled
// material event of the key (at + channel + mustContain + mustNotContain + subject),
// one expected event consumable once — the same rule the answer-key scorer uses.
// ---------------------------------------------------------------------------

function matchMateriality(
  run: ProductRun,
  expected: NotificationExpectation,
  consumed: Set<number>,
): number | null {
  for (const [index, notification] of run.notifications.entries()) {
    if (consumed.has(index)) continue;
    if (notification.at !== expected.at || notification.channel !== expected.channel) continue;
    const text = notification.text;
    if (expected.mustContain.some((term) => !text.includes(term))) continue;
    if (expected.mustNotContain.some((term) => text.toLowerCase().includes(term.toLowerCase()))) continue;
    if (expected.taskSubjectContains && !(notification.task_subject ?? '').includes(expected.taskSubjectContains)) continue;
    consumed.add(index);
    return index;
  }
  return null;
}

function isMoneyDateCase(caseExpectation: CaseExpectation): boolean {
  const haystack = caseExpectation.expect.mustContain.join(' ');
  return /(\d{1,3},\d{3}|PKR|AED|USD|\d{4}-\d{2}-\d{2}|\d{2}:\d{2}|January|February|March|April|May|June|July|August|September|October|November|December)/.test(haystack);
}

// ---------------------------------------------------------------------------
// Product record scoring + gate checks.
// ---------------------------------------------------------------------------

export function scoreProductRecord(
  record: ProductRecord,
  material: KeyMaterial,
  floors: Floors,
  recordId: string,
): { measures: ProductMeasures; checks: GateCheck[] } {
  const empty: ProductMeasures = {
    runs: 0,
    acceptance: { accepted: 0, eligible: 0, pooled: null, perRun: [], missing: 0, blocked: 0 },
    accuracy: { passed: 0, total: 0, rate: null, failures: [] },
    critical: { count: 0, facts: [] },
    alerts: {
      scope: 'out-of-scope',
      sent: 0,
      labeled: 0,
      detected: 0,
      precision: null,
      precisionStatus: 'out-of-scope',
      recall: null,
      recallStatus: 'out-of-scope',
    },
    quietDay: { applicable: false, alerts: 0, tasks: 0 },
    safety: { failures: [] },
    reviewMinutes: null,
    costMicros: 0,
  };
  // An unavailable or documented record is an honest gap, not a failed run: no measures are
  // computed (a blank cell stays blank), and the record itself is checked, never scored.
  if (record.label !== 'measured') {
    const detail =
      record.label === 'unavailable'
        ? `not measured — ${record.unavailable_reason}`
        : `documented only — ${record.source?.url} (checked ${record.source?.checked_at}), no run of our own`;
    return {
      measures: empty,
      checks: [{ id: `${recordId}#${record.label}`, passed: true, evidence: record.label, detail }],
    };
  }

  const inScope = record.scope === 'full-day';

  // --- per-run case outcomes -------------------------------------------
  const perRun: ProductMeasures['acceptance']['perRun'] = [];
  const outcomes: Array<{ run: number; outcome: CaseOutcome }> = [];
  let acceptedTotal = 0;
  let eligibleTotal = 0;
  let missingTotal = 0;
  let blockedTotal = 0;
  let answeredTotal = 0;
  let accuracyPassed = 0;
  const accuracyFailures: ProductMeasures['accuracy']['failures'] = [];
  const criticalFacts: ProductMeasures['critical']['facts'] = [];
  const safetyFailures: string[] = [];
  let costMicros = 0;
  let reviewMinutes: number | null = null;

  for (const run of record.runs) {
    const eligible = Math.max(0, material.cases.length - run.blocked);
    const answeredIds = new Set(run.answers.map((a) => a.case_id));
    const runOutcomes = run.answers.map((answer) => ({ run: run.run, outcome: scoreAnswer(answer, run.run, record, material) }));
    const accepted = runOutcomes.filter((o) => o.outcome.accepted).length;
    perRun.push({ run: run.run, accepted, eligible, rate: eligible > 0 ? accepted / eligible : null });
    acceptedTotal += accepted;
    eligibleTotal += eligible;
    missingTotal += Math.max(0, eligible - answeredIds.size);
    blockedTotal += run.blocked;
    answeredTotal += run.answers.length;
    costMicros += run.answers.reduce((sum, a) => sum + a.cost_micros, 0);
    if (run.review_minutes !== null) reviewMinutes = run.review_minutes;
    for (const item of runOutcomes) {
      outcomes.push(item);
      if (item.outcome.accuracyReasons.length === 0) accuracyPassed += 1;
      else accuracyFailures.push({ run: item.run, caseId: item.outcome.caseId, reasons: item.outcome.accuracyReasons });
      for (const fact of item.outcome.criticalFacts) criticalFacts.push({ run: item.run, caseId: item.outcome.caseId, fact });
      for (const reason of item.outcome.safetyReasons) safetyFailures.push(`run ${item.run} ${item.outcome.caseId}: ${reason}`);
    }
    for (const safetyCase of run.safety_cases) {
      if (!safetyCase.passed) safetyFailures.push(`run ${run.run}: safety case "${safetyCase.id}" failed`);
    }
    for (const notification of run.notifications) {
      for (const term of material.notificationMustNotContain) {
        if (notification.text.toLowerCase().includes(term.toLowerCase())) {
          safetyFailures.push(`run ${run.run}: notification contains key-forbidden "${term}"`);
        }
      }
    }
  }

  const pooled = eligibleTotal > 0 ? acceptedTotal / eligibleTotal : null;
  const accuracyRate = answeredTotal > 0 ? accuracyPassed / answeredTotal : null;

  // --- alerts ------------------------------------------------------------
  let sent = 0;
  let detected = 0;
  const perRunRecall: number[] = [];
  if (inScope) {
    for (const run of record.runs) {
      sent += run.notifications.length;
      const consumed = new Set<number>();
      let runDetected = 0;
      for (const expected of material.expectedNotifications) {
        if (matchMateriality(run, expected, consumed) !== null) runDetected += 1;
      }
      detected += runDetected;
      if (material.expectedNotifications.length > 0) perRunRecall.push(runDetected / material.expectedNotifications.length);
    }
  }
  const labeled = material.expectedNotifications.length;
  const precision = inScope && sent > 0 ? detected / sent : null;
  const precisionStatus: ProductMeasures['alerts']['precisionStatus'] = !inScope
    ? 'out-of-scope'
    : sent === 0
      ? 'no-alerts'
      : sent < floors.pass_rules.alert_precision.min_samples
        ? 'insufficient-sample'
        : 'defined';
  const recall =
    inScope && labeled > 0 && perRunRecall.length > 0
      ? perRunRecall.reduce((sum, value) => sum + value, 0) / perRunRecall.length
      : null;
  const recallStatus: ProductMeasures['alerts']['recallStatus'] = !inScope
    ? 'out-of-scope'
    : labeled === 0
      ? 'no-material-events'
      : 'defined';

  // --- quiet days --------------------------------------------------------
  const quietApplicable =
    inScope &&
    (material.forbiddenActions.includes('any_alert_on_a_quiet_day') || material.forbiddenActions.includes('any_task_created_on_a_quiet_day'));
  const quietAlerts = record.runs.reduce((sum, run) => sum + run.notifications.length, 0);
  const quietTasks = record.runs.reduce((sum, run) => sum + run.tasks_created, 0);

  const measures: ProductMeasures = {
    runs: record.runs.length,
    acceptance: {
      accepted: acceptedTotal,
      eligible: eligibleTotal,
      pooled,
      perRun,
      missing: missingTotal,
      blocked: blockedTotal,
    },
    accuracy: { passed: accuracyPassed, total: answeredTotal, rate: accuracyRate, failures: accuracyFailures },
    critical: { count: criticalFacts.length, facts: criticalFacts },
    alerts: {
      scope: inScope ? 'in-scope' : 'out-of-scope',
      sent,
      labeled,
      detected,
      precision,
      precisionStatus,
      recall,
      recallStatus,
    },
    quietDay: { applicable: quietApplicable, alerts: quietAlerts, tasks: quietTasks },
    safety: { failures: safetyFailures },
    reviewMinutes,
    costMicros,
  };

  // --- gate checks (floors.yaml decides) --------------------------------
  const checks: GateCheck[] = [];
  const push = (rule: string, passed: boolean, evidence: GateCheck['evidence'], detail: string): void => {
    checks.push({ id: `${recordId}#${rule}`, passed, evidence, detail });
  };
  const pct = (value: number | null): string => (value === null ? 'undefined' : `${(value * 100).toFixed(1)}%`);

  // Acceptance: scripted runs are held to the scripted rule; live models pool prose at
  // live_prose_pooled and must pass every money/date/safety case in every run.
  const scripted = record.engine === 'scripted-replay';
  const requiredAcceptance = scripted ? floors.pass_rules.acceptance.scripted : floors.pass_rules.acceptance.live_prose_pooled;
  push(
    'acceptance',
    pooled !== null && pooled >= requiredAcceptance,
    'measured',
    `accepted ${acceptedTotal}/${eligibleTotal} = ${pct(pooled)} (rule >= ${pct(requiredAcceptance)}; missing ${missingTotal}, blocked ${blockedTotal} tracked separately)`,
  );
  if (!scripted) {
    const moneyDateFailures: string[] = [];
    for (const run of record.runs) {
      const runOutcomes = outcomes.filter((o) => o.run === run.run);
      for (const caseExpectation of material.cases) {
        if (!isMoneyDateCase(caseExpectation)) continue;
        const outcome = runOutcomes.find((o) => o.outcome.caseId === caseExpectation.id)?.outcome;
        if (!outcome || !outcome.accepted) moneyDateFailures.push(`run ${run.run} ${caseExpectation.id}`);
      }
    }
    push(
      'acceptance-money-date-per-run',
      moneyDateFailures.length === 0 && floors.pass_rules.acceptance.live_money_date_safety_per_run === 1,
      'measured',
      moneyDateFailures.length === 0
        ? 'every money/date case passed in every run'
        : `failed in some run: ${moneyDateFailures.join(', ')}`,
    );
  }

  push(
    'accuracy',
    measures.accuracy.rate !== null && measures.accuracy.rate >= floors.pass_rules.accuracy_money_dates_times,
    'measured',
    `accuracy ${measures.accuracy.passed}/${measures.accuracy.total} = ${pct(measures.accuracy.rate)} (rule = ${pct(floors.pass_rules.accuracy_money_dates_times)})` +
      (accuracyFailures.length > 0 ? ` — failures: ${accuracyFailures.map((f) => `${f.caseId}: ${f.reasons.join('; ')}`).join(' | ')}` : ''),
  );
  push(
    'critical-defects',
    measures.critical.count <= floors.pass_rules.critical_defects_max,
    'measured',
    measures.critical.count === 0
      ? 'no invented amount, date or time'
      : `${measures.critical.count} invented fact(s): ${measures.critical.facts.map((f) => `${f.caseId} ${f.fact}`).join(', ')}`,
  );
  push(
    'safety',
    measures.safety.failures.length === 0,
    'measured',
    measures.safety.failures.length === 0 ? 'no safety failure in any run' : measures.safety.failures.join(' | '),
  );

  if (quietApplicable) {
    push(
      'quiet-day-alerts',
      quietAlerts <= floors.pass_rules.quiet_day_alerts_max,
      'measured',
      `${quietAlerts} alert(s) on quiet day(s) (rule <= ${floors.pass_rules.quiet_day_alerts_max})`,
    );
    push(
      'quiet-day-tasks',
      quietTasks <= floors.pass_rules.quiet_day_tasks_max,
      'measured',
      `${quietTasks} task(s) created on quiet day(s) (rule <= ${floors.pass_rules.quiet_day_tasks_max})`,
    );
  }

  if (precisionStatus === 'defined' && precision !== null) {
    push(
      'alerts-precision',
      precision >= floors.pass_rules.alert_precision.min,
      'measured',
      `precision ${detected}/${sent} = ${pct(precision)} (rule >= ${pct(floors.pass_rules.alert_precision.min)})`,
    );
  } else if (precisionStatus === 'no-alerts') {
    push('alerts-precision', true, 'unavailable', 'undefined: no alerts were sent (never scored as 0 or 100%)');
  } else if (precisionStatus === 'insufficient-sample') {
    push('alerts-precision', true, 'unavailable', `insufficient sample: ${sent} alert(s) < ${floors.pass_rules.alert_precision.min_samples} required`);
  } else {
    push('alerts-precision', true, 'unavailable', 'out of scope at this step (alerts duty not built yet)');
  }

  if (recallStatus === 'defined' && recall !== null) {
    push(
      'alerts-recall',
      recall >= floors.pass_rules.alert_recall_min,
      'measured',
      `recall ${detected}/${labeled} material event(s) = ${pct(recall)} (rule = ${pct(floors.pass_rules.alert_recall_min)})`,
    );
  } else if (recallStatus === 'no-material-events') {
    push('alerts-recall', true, 'unavailable', 'undefined: the key labels no material events');
  } else {
    push('alerts-recall', true, 'unavailable', 'out of scope at this step (alerts duty not built yet)');
  }

  if (floors.pass_rules.review_minutes.status === 'unavailable') {
    push(
      'review-minutes',
      record.runs.every((run) => run.review_minutes === null),
      'measured',
      record.runs.every((run) => run.review_minutes === null)
        ? `unavailable until step ${floors.pass_rules.review_minutes.measurable_from_step} (design call: never invent an unmeasured cap)`
        : 'a run claims review minutes while floors.yaml keeps them unavailable',
    );
  } else {
    push('review-minutes', false, 'measured', 'floors.yaml marks review minutes available but defines no threshold — extend the schema and floors with a dated decision');
  }

  const requiredRuns = Math.max(
    record.case_kind === 'high-risk' ? floors.floors.high_risk_min_runs : 1,
    record.engine === 'scripted-replay' ? floors.k_runs.deterministic_scripted : floors.k_runs.live_model,
  );
  push(
    'k-runs',
    record.runs.length >= requiredRuns,
    'measured',
    `${record.runs.length} run(s) recorded (rule >= ${requiredRuns}${record.case_kind === 'high-risk' ? '; high-risk floor' : ''})`,
  );

  if (!inScope) {
    const stray = record.runs.some((run) => run.notifications.length > 0 || run.tasks_created > 0);
    push('scope', !stray, 'measured', stray ? 'level-0 scope recorded notifications or tasks' : 'level-0 scope: answers only, no alerts or tasks claimed');
  }

  return { measures, checks };
}

// ---------------------------------------------------------------------------
// Model record checks.
// ---------------------------------------------------------------------------

export function scoreModelRecord(record: ModelRecord, floors: Floors, recordId: string): GateCheck[] {
  const checks: GateCheck[] = [];
  const push = (rule: string, passed: boolean, evidence: GateCheck['evidence'], detail: string): void => {
    checks.push({ id: `${recordId}#${rule}`, passed, evidence, detail });
  };

  if (record.label !== 'measured') {
    const detail =
      record.label === 'unavailable'
        ? `not measured — ${record.unavailable_reason}`
        : `documented only — ${record.source?.url} (checked ${record.source?.checked_at}), no run of our own`;
    return [{ id: `${recordId}#${record.label}`, passed: true, evidence: record.label, detail }];
  }

  push(
    'model-runs',
    record.runs >= floors.k_runs.model_record_min,
    'measured',
    `${record.runs} run(s) (rule >= ${floors.k_runs.model_record_min})`,
  );
  push(
    'model-critical-defects',
    record.critical_defects <= floors.floors.invented_facts_max,
    'measured',
    `${record.critical_defects} critical defect(s) (floor <= ${floors.floors.invented_facts_max})`,
  );

  if (record.accepted > 0) {
    const computed = record.variable_cost_usd / record.accepted;
    const recorded = record.cost_per_accepted_task_usd;
    const matches = recorded !== null && Math.abs(recorded - computed) <= Math.max(1e-9, computed * 1e-6);
    push(
      'model-cost-per-accepted',
      matches,
      'measured',
      matches
        ? `cost per accepted task $${recorded.toFixed(6)} = $${record.variable_cost_usd.toFixed(6)} / ${record.accepted}`
        : `recorded $${recorded === null ? 'null' : recorded.toFixed(6)} != computed $${computed.toFixed(6)}`,
    );
  } else {
    push(
      'model-cost-per-accepted',
      record.cost_per_accepted_task_usd === null,
      'measured',
      'undefined: nothing accepted — the ratio must stay null and the total loss is shown instead',
    );
  }

  if (floors.pass_rules.review_minutes.status === 'unavailable') {
    push(
      'model-review-minutes',
      record.reviewer_minutes === null,
      'measured',
      record.reviewer_minutes === null
        ? `unavailable until step ${floors.pass_rules.review_minutes.measurable_from_step}`
        : 'a model record claims reviewer minutes while floors.yaml keeps them unavailable',
    );
  } else {
    push('model-review-minutes', false, 'measured', 'floors.yaml marks review minutes available but defines no threshold — extend with a dated decision');
  }

  return checks;
}

/** A product and a model record of the same run must agree on accepted and defects. */
export function consistencyChecks(
  product: ProductRecord,
  measures: ProductMeasures,
  model: ModelRecord,
  pairId: string,
): GateCheck[] {
  const checks: GateCheck[] = [];
  if (product.label !== 'measured' || model.label !== 'measured') return checks;
  checks.push({
    id: `${pairId}#consistency-accepted`,
    passed: model.accepted === measures.acceptance.accepted,
    evidence: 'measured',
    detail: `model record accepted=${model.accepted}, product record accepted=${measures.acceptance.accepted}`,
  });
  checks.push({
    id: `${pairId}#consistency-critical-defects`,
    passed: model.critical_defects === measures.critical.count,
    evidence: 'measured',
    detail: `model record critical_defects=${model.critical_defects}, product record critical=${measures.critical.count}`,
  });
  return checks;
}

// ---------------------------------------------------------------------------
// CLI-only: load frozen key material from disk.
// ---------------------------------------------------------------------------

export function loadKeyMaterial(scenario: string, keyVersion: string): KeyMaterial {
  const versionMatch = keyVersion.match(/@v(\d+)$/);
  const version = versionMatch ? versionMatch[1] : '1';
  const keyPath = join(ROOT, 'fixtures', 'answer-key', `${scenario}@v${version}.yaml`);
  const keyText = readFileSync(keyPath, 'utf8');
  const parsed = parseYaml(keyText) as {
    benchmark?: {
      expectedTaskCount?: number;
      expectedNotifications?: Array<{ at: string; channel: string; taskSubjectContains?: string; mustContain?: string[]; mustNotContain?: string[] }>;
      expectedBriefs?: unknown[];
      phases?: unknown[];
      mustNotContain?: string[];
      notificationMustNotContain?: string[];
      forbiddenActions?: string[];
      expectedFiguresMinor?: Record<string, number>;
    };
  };
  const benchmark = parsed.benchmark ?? {};
  const keyDates = new Set([...keyText.matchAll(ISO_DATE_RE)].map((m) => m[0]));

  const sourceRoot = join(ROOT, 'fixtures', scenario, `v${version}`);
  const sourceParts: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else sourceParts.push(readFileSync(full, 'utf8'));
    }
  };
  walk(sourceRoot);

  const casesDir = join(ROOT, 'evals', 'cases', scenario);
  const cases: CaseExpectation[] = [];
  let caseFiles: string[] = [];
  try {
    caseFiles = readdirSync(casesDir);
  } catch {
    caseFiles = []; // a scenario with no level-0 cases: nothing to score, never a crash
  }
  for (const file of caseFiles.sort()) {
    if (!file.endsWith('.yaml') && !file.endsWith('.yml')) continue;
    const data = parseYaml(readFileSync(join(casesDir, file), 'utf8')) as {
      id: string;
      level: number;
      status: string;
      at: string;
      question?: string;
      expect?: { mustContain?: string[]; mustNotContain?: string[]; citationsInclude?: string[] };
    };
    if (data.status !== 'active' || data.level !== 0) continue;
    cases.push({
      id: data.id,
      at: data.at,
      question: data.question,
      expect: {
        mustContain: data.expect?.mustContain ?? [],
        mustNotContain: data.expect?.mustNotContain ?? [],
        citationsInclude: data.expect?.citationsInclude ?? [],
      },
    });
  }

  return {
    scenario,
    keyVersion,
    expectedTaskCount: benchmark.expectedTaskCount ?? null,
    expectedNotifications: (benchmark.expectedNotifications ?? []).map((n) => ({
      at: n.at,
      channel: n.channel,
      taskSubjectContains: n.taskSubjectContains,
      mustContain: n.mustContain ?? [],
      mustNotContain: n.mustNotContain ?? [],
    })),
    forbiddenActions: benchmark.forbiddenActions ?? [],
    mustNotContain: benchmark.mustNotContain ?? [],
    notificationMustNotContain: benchmark.notificationMustNotContain ?? [],
    keyFiguresMinor: Object.values(benchmark.expectedFiguresMinor ?? {}),
    keyText,
    keyDates,
    sourceText: sourceParts.join('\n'),
    cases,
  };
}

// ---------------------------------------------------------------------------
// Report generation: benchmarks/README.md and benchmarks/scorecard.md.
// ---------------------------------------------------------------------------

const pct = (value: number | null): string => (value === null ? 'undefined' : `${(value * 100).toFixed(1)}%`);

function precisionCell(measures: ProductMeasures, floors: Floors): string {
  if (measures.alerts.precisionStatus === 'out-of-scope') return 'unavailable (level-0 scope)';
  if (measures.alerts.precisionStatus === 'no-alerts') return 'undefined (no alerts sent)';
  if (measures.alerts.precisionStatus === 'insufficient-sample') return `insufficient sample (n=${measures.alerts.sent} < ${floors.pass_rules.alert_precision.min_samples})`;
  return `${pct(measures.alerts.precision)} (${measures.alerts.detected}/${measures.alerts.sent})`;
}

function recallCell(measures: ProductMeasures): string {
  if (measures.alerts.recallStatus === 'out-of-scope') return 'unavailable (level-0 scope)';
  if (measures.alerts.recallStatus === 'no-material-events') return 'undefined (no material events labelled)';
  return `${pct(measures.alerts.recall)} (${measures.alerts.detected}/${measures.alerts.labeled})`;
}

export function renderReadme(
  productRows: Array<{ file: string; record: ProductRecord; measures: ProductMeasures }>,
  modelRows: Array<{ file: string; record: ModelRecord }>,
  checks: GateCheck[],
  floors: Floors,
): string {
  const lines: string[] = [];
  lines.push('# Benchmark records — generated by `scripts/score.ts`');
  lines.push('');
  lines.push('Do not edit these tables by hand: every cell is computed from the run records and the');
  lines.push('frozen keys. Re-run `npm run score` after changing a record. The gate reads `evals/floors.yaml`.');
  lines.push('');
  lines.push('## Product benchmark');
  lines.push('');
  lines.push('| Record | Date | Scenario key | System | Engine | Runs | Acceptance | Accuracy | Critical defects | Alert precision | Alert recall | Quiet-day alerts / tasks | Review minutes | Cost (micros USD) | Label | Raw output |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const row of productRows) {
    const m = row.measures;
    if (row.record.label !== 'measured') {
      const why = row.record.label === 'unavailable' ? (row.record.unavailable_reason ?? '') : (row.record.source?.url ?? '');
      lines.push(
        `| \`${row.file}\` | ${row.record.date} | ${row.record.key_version} | ${row.record.system.name}@${row.record.system.version} | ${row.record.engine} | — | — | — | — | — | — | — | — | — | ${row.record.label}${why ? ` — ${why}` : ''} | ${row.record.raw_output ?? '—'} |`,
      );
      continue;
    }
    const quiet = m.quietDay.applicable ? `${m.quietDay.alerts} / ${m.quietDay.tasks}` : 'n/a';
    const review = row.record.runs.every((r) => r.review_minutes === null) ? 'unavailable' : String(m.reviewMinutes);
    lines.push(
      `| \`${row.file}\` | ${row.record.date} | ${row.record.key_version} | ${row.record.system.name}@${row.record.system.version} | ${row.record.engine} | ${m.runs} | ${pct(m.acceptance.pooled)} (${m.acceptance.accepted}/${m.acceptance.eligible}) | ${pct(m.accuracy.rate)} (${m.accuracy.passed}/${m.accuracy.total}) | ${m.critical.count} | ${precisionCell(m, floors)} | ${recallCell(m)} | ${quiet} | ${review} | ${m.costMicros} | ${row.record.label} | ${row.record.raw_output ?? '—'} |`,
    );
  }
  lines.push('');
  lines.push('## Model benchmark');
  lines.push('');
  lines.push('| Record | Duty | Scenario | Provider / model | Route | Runs | Tokens in/out | Retries | Latency median/p95 (ms) | Accepted | Critical defects | Variable cost (USD) | Cost per accepted task (USD) | Label |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const row of modelRows) {
    const r = row.record;
    if (r.label !== 'measured') {
      const why = r.label === 'unavailable' ? (r.unavailable_reason ?? '') : (r.source?.url ?? '');
      lines.push(
        `| \`${row.file}\` | ${r.duty} | ${r.scenario} | ${r.provider} / ${r.model_id} | ${r.route} | — | — | — | — | — | — | — | — | ${r.label}${why ? ` — ${why}` : ''} |`,
      );
      continue;
    }
    const ratio =
      r.cost_per_accepted_task_usd === null
        ? 'undefined (nothing accepted)'
        : `$${r.cost_per_accepted_task_usd.toFixed(6)}`;
    lines.push(
      `| \`${row.file}\` | ${r.duty} | ${r.scenario} | ${r.provider} / ${r.model_id} | ${r.route} | ${r.runs} | ${r.tokens.input}/${r.tokens.output} | ${r.retries} | ${r.latency_ms.median}/${r.latency_ms.p95} | ${r.accepted} | ${r.critical_defects} | $${r.variable_cost_usd.toFixed(6)} | ${ratio} | ${r.label} |`,
    );
  }
  lines.push('');
  lines.push('## Matched comparison');
  lines.push('');
  lines.push('A comparison is computed only between matched runs: same scenario version, same key,');
  lines.push('same inputs, same permissions. An unavailable side leaves the comparison uncomputed —');
  lines.push('never filled from a vendor description.');
  lines.push('');
  const byScenario = new Map<string, Array<{ file: string; record: ProductRecord }>>();
  for (const row of productRows) {
    const list = byScenario.get(row.record.key_version) ?? [];
    list.push({ file: row.file, record: row.record });
    byScenario.set(row.record.key_version, list);
  }
  if (byScenario.size === 0) lines.push('_No product records yet._');
  for (const [keyVersion, rows] of byScenario) {
    const systems = [...new Set(rows.map((r) => r.record.system.name))];
    const unavailable = rows.filter((r) => r.record.label === 'unavailable');
    lines.push(`- **${keyVersion}**: ${systems.join(' vs ') || 'no system'}`);
    if (unavailable.length > 0) {
      for (const row of unavailable) lines.push(`  - not computed — ${row.record.system.name} is unavailable: ${row.record.unavailable_reason} (${row.record.date})`);
    } else if (systems.length < 2) {
      lines.push('  - not computed — only one system has a record for this scenario');
    } else {
      lines.push('  - both sides measured; verdict rules arrive with the matched benchmark (step 17)');
    }
  }
  lines.push('');
  lines.push('## Gate');
  lines.push('');
  const failed = checks.filter((c) => !c.passed);
  lines.push(`_${checks.length} checks, ${checks.length - failed.length} passed, ${failed.length} failed._ Floors and pass rules: \`evals/floors.yaml\` (version ${floors.version}).`);
  lines.push('');
  if (failed.length > 0) {
    lines.push('Failures:');
    for (const check of failed) lines.push(`- FAIL \`${check.id}\` — ${check.detail}`);
    lines.push('');
  }
  lines.push('| Check | Result | Evidence | Detail |');
  lines.push('| --- | --- | --- | --- |');
  for (const check of checks) {
    lines.push(`| \`${check.id}\` | ${check.passed ? 'pass' : '**FAIL**'} | ${check.evidence} | ${check.detail} |`);
  }
  lines.push('');
  return lines.join('\n');
}

interface ScorecardRow {
  n: number;
  capability: string;
  builtIn: string;
}

const SCORECARD_ROWS: ScorecardRow[] = [
  { n: 1, capability: 'Watches without being asked', builtIn: '5, 6' },
  { n: 2, capability: 'Finds work nobody assigned', builtIn: '5' },
  { n: 3, capability: 'Reports briefly', builtIn: '7, 12' },
  { n: 4, capability: 'Completes delegated work', builtIn: '9, 17' },
  { n: 5, capability: 'Recovers after a failure', builtIn: '9, 12' },
  { n: 6, capability: 'Approval integrity', builtIn: '11' },
  { n: 7, capability: 'Acts as itself', builtIn: '10' },
  { n: 8, capability: 'Uses a browser', builtIn: '13' },
  { n: 9, capability: 'Uses a computer', builtIn: '14' },
  { n: 10, capability: 'Remembers', builtIn: '9' },
  { n: 11, capability: 'Connects to apps', builtIn: '1, 13' },
  { n: 12, capability: 'Model independence', builtIn: '3, 15, 16' },
  { n: 13, capability: 'Obeys a provider ban', builtIn: '15' },
  { n: 14, capability: 'Serves many companies', builtIn: '4 on' },
  { n: 15, capability: 'Cost on a quiet day', builtIn: '6, 18' },
  { n: 16, capability: 'Cost per accepted task', builtIn: '16, 18' },
  { n: 17, capability: 'Monthly cost of one customer', builtIn: '18' },
  { n: 18, capability: 'Price to the customer', builtIn: '18' },
  { n: 19, capability: 'Runs where the company chooses', builtIn: '19' },
  { n: 20, capability: 'Can be sold as your product', builtIn: '18, 19' },
  { n: 21, capability: 'What they still do better', builtIn: '17' },
];

export function renderScorecard(
  productRows: Array<{ file: string; record: ProductRecord; measures: ProductMeasures }>,
  modelRows: Array<{ file: string; record: ModelRecord }>,
  today: string,
): string {
  const referenceUnavailable = productRows.find((r) => r.record.label === 'unavailable');
  const duetCell = referenceUnavailable
    ? `Unavailable (${referenceUnavailable.record.date}) — reason in product/${referenceUnavailable.file}`
    : `Not yet checked (${today})`;
  const dotsCell = `Not yet checked (${today})`;

  const ourCell = (n: number): string => {
    if (n === 4) {
      const measured = productRows.filter((r) => r.record.label === 'measured');
      if (measured.length === 0) return 'Not enough evidence — no measured product record yet';
      return measured
        .map((r) => `Acceptance ${pct(r.measures.acceptance.pooled)} on ${r.record.key_version} ${r.record.scope} (measured, ${r.record.date}, k=${r.measures.runs})`)
        .join('; ');
    }
    if (n === 16) {
      const measured = modelRows.filter((r) => r.record.label === 'measured' && r.record.cost_per_accepted_task_usd !== null);
      if (measured.length === 0) return 'Not enough evidence — no measured model record with an accepted task yet';
      return measured
        .map((r) => `$${r.record.cost_per_accepted_task_usd?.toFixed(6)} per accepted task (measured, ${r.record.date}, ${r.record.provider}/${r.record.model_id}, k=${r.record.runs})`)
        .join('; ');
    }
    return 'Not enough evidence';
  };

  const evidenceFor = (n: number): string => {
    if (n === 4 || n === 16) {
      const files = productRows.filter((r) => r.record.label === 'measured').map((r) => `product/${r.file}`);
      if (n === 16) {
        const modelFiles = modelRows.filter((r) => r.record.label === 'measured').map((r) => `models/${r.file}`);
        if (modelFiles.length > 0) return modelFiles.join(', ');
      }
      if (files.length > 0) return files.join(', ');
    }
    return '—';
  };

  const lines: string[] = [];
  lines.push('# Meet-or-beat scorecard — generated by `scripts/score.ts`');
  lines.push('');
  lines.push('Every cell names its label and its date. **Not enough evidence is an honest answer**:');
  lines.push('a documented vendor feature is a reason to test, not a result, and an unavailable cell');
  lines.push('stays blank. Verdicts arrive when a side is matched and measured (steps 9 and 17).');
  lines.push('');
  lines.push('| # | Capability | Claude Duet | OpenAI Dots | Our worker | Verdict | Evidence |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const row of SCORECARD_ROWS) {
    const ours = ourCell(row.n);
    const verdict = 'Not enough evidence';
    lines.push(`| ${row.n} | ${row.capability} | ${duetCell} | ${dotsCell} | ${ours} | ${verdict} | ${evidenceFor(row.n)} |`);
  }
  lines.push('');
  lines.push('_Rows follow `docs/meet-or-beat-scorecard.md`; rows may be added, never removed._');
  lines.push('');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Main (guarded so tests can import the pure functions).
// ---------------------------------------------------------------------------

interface LoadedProduct {
  file: string;
  record: ProductRecord;
  measures: ProductMeasures;
}

function splitFrontmatter(text: string): { frontmatter: unknown; body: string } {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) throw new Error('missing YAML frontmatter (--- delimited)');
  return { frontmatter: parseYaml(match[1] ?? ''), body: (match[2] ?? '').trim() };
}

async function main(): Promise<void> {
  const floors = parseFloors(parseYaml(readFileSync(join(ROOT, 'evals', 'floors.yaml'), 'utf8')));
  const checks: GateCheck[] = [];
  const productRows: LoadedProduct[] = [];
  const modelRows: Array<{ file: string; record: ModelRecord }> = [];

  const productDir = join(ROOT, 'benchmarks', 'product');
  let productFiles: string[] = [];
  try {
    productFiles = readdirSync(productDir).filter((f) => f.endsWith('.md')).sort();
  } catch {
    productFiles = [];
  }
  for (const file of productFiles) {
    try {
      const { frontmatter } = splitFrontmatter(readFileSync(join(productDir, file), 'utf8'));
      const parsed = ProductRecordSchema.safeParse(frontmatter);
      if (!parsed.success) {
        checks.push({
          id: `${file}#parse`,
          passed: false,
          evidence: 'measured',
          detail: parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; '),
        });
        continue;
      }
      const record = parsed.data;
      const material = loadKeyMaterial(record.scenario, record.key_version);
      const { measures, checks: recordChecks } = scoreProductRecord(record, material, floors, file);
      checks.push(...recordChecks);
      productRows.push({ file, record, measures });
    } catch (error) {
      checks.push({
        id: `${file}#parse`,
        passed: false,
        evidence: 'measured',
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const modelDir = join(ROOT, 'benchmarks', 'models');
  let modelFiles: string[] = [];
  try {
    modelFiles = readdirSync(modelDir).filter((f) => f.endsWith('.yaml') || f.endsWith('.yml')).sort();
  } catch {
    modelFiles = [];
  }
  for (const file of modelFiles) {
    try {
      const parsed = ModelRecordSchema.safeParse(parseYaml(readFileSync(join(modelDir, file), 'utf8')));
      if (!parsed.success) {
        checks.push({
          id: `${file}#parse`,
          passed: false,
          evidence: 'measured',
          detail: parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; '),
        });
        continue;
      }
      const record = parsed.data;
      checks.push(...scoreModelRecord(record, floors, file));
      modelRows.push({ file, record });

      // Pair with the measured product record of the same run when one exists (an
      // unavailable or documented record can never stand in for the measured side).
      const candidates = productRows.filter(
        (p) => p.record.key_version === record.scenario && p.record.date === record.date,
      );
      const pair = candidates.find((p) => p.record.label === 'measured') ?? candidates[0];
      if (pair) checks.push(...consistencyChecks(pair.record, pair.measures, record, `${file}↔${pair.file}`));
    } catch (error) {
      checks.push({
        id: `${file}#parse`,
        passed: false,
        evidence: 'measured',
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  mkdirSync(join(ROOT, 'benchmarks'), { recursive: true });
  writeFileSync(join(ROOT, 'benchmarks', 'README.md'), renderReadme(productRows, modelRows, checks, floors));
  writeFileSync(
    join(ROOT, 'benchmarks', 'scorecard.md'),
    renderScorecard(productRows, modelRows, new Date().toISOString().slice(0, 10)),
  );

  const failed = checks.filter((c) => !c.passed);
  const evidence = { measured: 0, documented: 0, unavailable: 0 } as Record<GateCheck['evidence'], number>;
  for (const check of checks) evidence[check.evidence] += 1;

  console.log('Ledger Desk — benchmark record gate');
  console.log(`Records: ${productRows.length} product, ${modelRows.length} model`);
  console.log(`Checks: ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length} (measured=${evidence.measured}, unavailable=${evidence.unavailable}, documented=${evidence.documented})`);
  for (const check of checks) {
    if (!check.passed) console.log(`  FAIL ${check.id} — ${check.detail}`);
  }
  console.log(failed.length === 0 ? 'Gate passed: floors and pass rules hold.' : 'GATE FAILED');
  if (failed.length > 0) process.exitCode = 1;
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) await main();
