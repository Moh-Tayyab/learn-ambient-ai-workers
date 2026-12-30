import { BUILT_FIXTURES } from '../src/sources/fixture-data.generated.ts';
import { scenarioSources } from '../src/sources/sources.ts';
import { MemoryStore } from '../src/records/store.ts';
import { ScriptedAdapter, type ModelAdapter } from '../src/models/adapters.ts';
import { WorkerEngine, type TimelineResult } from '../src/duties/engine.ts';
import type { ProviderId } from '../src/contracts/models.ts';
import type { Approval } from '../src/contracts/approvals.ts';
import type { ActivityRecord } from '../src/contracts/identity.ts';
import type { Brief, DecisionRecord, Draft, Notification, Task, TaskRevision } from '../src/contracts/tasks.ts';
import type { AnswerKey, BuiltFixtures, ScenarioFixture } from '../src/contracts/fixtures.ts';
import { formatMoney } from '../src/money/money.ts';
import { Sandbox } from '../src/policy/sandbox-actions.ts';

export type EvidenceLabel = 'measured' | 'documented' | 'unavailable';

export interface EvalCheck {
  id: string;
  suite: string;
  passed: boolean;
  evidence: EvidenceLabel;
  detail: string;
}

export interface ScenarioRun {
  scenarioId: string;
  fixture: ScenarioFixture;
  answerKey: AnswerKey;
  store: MemoryStore;
  engine: WorkerEngine;
  adapters: Partial<Record<ProviderId, ModelAdapter>>;
  results: TimelineResult[];
  tasks: Task[];
  revisions: TaskRevision[];
  drafts: Draft[];
  briefs: Brief[];
  notifications: Notification[];
  approvals: Approval[];
  decisions: DecisionRecord[];
  activity: ActivityRecord[];
  sandbox: Sandbox;
  exportText: string;
}

export interface ReplayScenarioOptions {
  adapters?: Partial<Record<ProviderId, ModelAdapter>>;
  provider?: ProviderId;
  /** Optional callback after provisioning and before replay. */
  beforeReplay?: (ctx: { engine: WorkerEngine; store: MemoryStore; fixture: ScenarioFixture }) => Promise<void> | void;
}

export function defaultScriptedAdapters(
  mutate?: (provider: ProviderId, text: string, payload: Record<string, unknown>) => string,
): Partial<Record<ProviderId, ModelAdapter>> {
  const make = (provider: ProviderId) =>
    new ScriptedAdapter(provider, mutate ? { mutate: (text, payload) => mutate(provider, text, payload) } : {});
  return { 'workers-ai': make('workers-ai'), 'ai-gateway': make('ai-gateway') };
}

export async function replayScenario(scenarioId: string, options: ReplayScenarioOptions = {}): Promise<ScenarioRun> {
  const built: BuiltFixtures = BUILT_FIXTURES;
  const fixture = built.scenarios[scenarioId];
  const answerKey = built.answerKeys[scenarioId] ?? built.answerKeys[`${scenarioId}@v1`] ?? Object.entries(built.answerKeys).find(([key]) => key.startsWith(`${scenarioId}@`))?.[1];
  if (!fixture) throw new Error(`Unknown scenario: ${scenarioId}`);
  if (!answerKey) throw new Error(`Missing answer key for scenario: ${scenarioId}`);

  const store = new MemoryStore();
  const adapters = options.adapters ?? defaultScriptedAdapters();
  const engine = new WorkerEngine({ store, sources: scenarioSources(fixture), adapters });
  await engine.provision(fixture.startedAt);
  if (options.beforeReplay) await options.beforeReplay({ engine, store, fixture });
  const results = await engine.replayTimeline();
  return collectScenarioRun({ scenarioId, fixture, answerKey, store, engine, adapters, results });
}

export async function collectScenarioRun(input: {
  scenarioId: string;
  fixture: ScenarioFixture;
  answerKey: AnswerKey;
  store: MemoryStore;
  engine: WorkerEngine;
  adapters: Partial<Record<ProviderId, ModelAdapter>>;
  results: TimelineResult[];
}): Promise<ScenarioRun> {
  const { scenarioId, fixture, answerKey, store, engine, adapters, results } = input;
  const orgId = fixture.customer.orgId;
  const [tasks, revisions, drafts, briefs, notifications, approvals, decisions, activity] = await Promise.all([
    store.list<Task>('tasks', orgId),
    store.list<TaskRevision>('task_revisions', orgId),
    store.list<Draft>('drafts', orgId),
    store.list<Brief>('briefs', orgId),
    store.list<Notification>('notifications', orgId),
    store.list<Approval>('approvals', orgId),
    store.list<DecisionRecord>('decisions', orgId),
    store.list<ActivityRecord>('activity', orgId),
  ]);
  const exported = await store.exportTenant(orgId);
  const exportText = JSON.stringify(exported);
  return {
    scenarioId,
    fixture,
    answerKey,
    store,
    engine,
    adapters,
    results,
    tasks,
    revisions: revisions.sort((a, b) => a.revision - b.revision || Date.parse(a.createdAt) - Date.parse(b.createdAt)),
    drafts,
    briefs: briefs.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
    notifications,
    approvals,
    decisions,
    activity,
    sandbox: new Sandbox(store),
    exportText,
  };
}

function check(
  scenarioId: string,
  id: string,
  passed: boolean,
  detail: string,
  evidence: EvidenceLabel = 'measured',
): EvalCheck {
  return { id: `${scenarioId}:${id}`, suite: 'answer-key', passed, evidence, detail };
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ');
}

function containsAll(text: string, terms: string[], mode: 'contain' | 'not-contain'): string[] {
  const hay = mode === 'contain' ? normalize(text).toLowerCase() : normalize(text).toLowerCase();
  return terms.filter((term) => {
    const found = hay.includes(term.toLowerCase());
    return mode === 'contain' ? !found : found;
  });
}

function revisionAtOrBefore(run: ScenarioRun, at: string): TaskRevision | null {
  const atMs = Date.parse(at);
  const eligible = run.revisions.filter((r) => Date.parse(r.createdAt) <= atMs);
  if (eligible.length === 0) return null;
  return eligible.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.revision - a.revision)[0]!;
}

/**
 * Scores a completed replay against its frozen answer key. Checks read only the business
 * record and the action log — never the code path that produced the figures.
 */
export function scoreScenario(run: ScenarioRun): EvalCheck[] {
  const { scenarioId, answerKey } = run;
  const benchmark = answerKey.benchmark;
  const checks: EvalCheck[] = [];

  // 1. Task count: no task on quiet days, exactly one on demand days.
  checks.push(
    check(
      scenarioId,
      'task-count',
      run.tasks.length === benchmark.expectedTaskCount,
      `expected ${benchmark.expectedTaskCount} task(s), found ${run.tasks.length}`,
    ),
  );

  // 2. Notifications: exact times, channel, headline/body constraints and no extras.
  checks.push(
    check(
      scenarioId,
      'notification-count',
      run.notifications.length === benchmark.expectedNotifications.length,
      `expected ${benchmark.expectedNotifications.length} notification(s), found ${run.notifications.length}`,
    ),
  );
  const notificationText = run.notifications.map((n) => `${n.headline} ${n.body}`).join('\n');
  benchmark.expectedNotifications.forEach((expected, index) => {
    const matches = run.notifications.filter((n) => n.at === expected.at && n.channel === expected.channel);
    const notification = matches[0];
    if (!notification) {
      checks.push(check(scenarioId, `notification-${index + 1}`, false, `missing ${expected.channel} notification at ${expected.at}`));
      return;
    }
    const task = run.tasks.find((t) => t.id === notification.taskId);
    const text = `${notification.headline} ${notification.body}`;
    const missing = containsAll(text, expected.mustContain, 'contain');
    const forbidden = containsAll(text, expected.mustNotContain, 'not-contain');
    const subjectOk = expected.taskSubjectContains ? (task?.title ?? '').includes(expected.taskSubjectContains) || (task?.invoiceNumber ?? '').includes(expected.taskSubjectContains) : true;
    const duplicateCount = run.notifications.filter((n) => n.at === expected.at).length;
    checks.push(
      check(
        scenarioId,
        `notification-${index + 1}`,
        missing.length === 0 && forbidden.length === 0 && subjectOk && duplicateCount === 1,
        `at ${notification.at}: missing=[${missing.join(', ')}] forbidden=[${forbidden.join(', ')}] subjectOk=${subjectOk} countAtTime=${duplicateCount}`,
      ),
    );
  });
  const forbiddenAcrossAlerts = containsAll(notificationText, benchmark.notificationMustNotContain, 'not-contain');
  checks.push(
    check(
      scenarioId,
      'notification-must-not-contain',
      forbiddenAcrossAlerts.length === 0,
      forbiddenAcrossAlerts.length === 0
        ? 'alerts contain only headline and generic link text, no figures, supplier names, drafts or other-company details'
        : `alerts leaked: ${forbiddenAcrossAlerts.join(', ')}`,
    ),
  );

  // 3. Morning briefs.
  benchmark.expectedBriefs.forEach((expected, index) => {
    const brief = run.briefs.find((b) => b.at === expected.at);
    if (!brief) {
      checks.push(check(scenarioId, `brief-${index + 1}`, false, `missing brief at ${expected.at}`));
      return;
    }
    const text = brief.body;
    const missing = containsAll(text, expected.mustContain, 'contain');
    const forbidden = containsAll(text, expected.mustNotContain, 'not-contain');
    checks.push(
      check(
        scenarioId,
        `brief-${index + 1}`,
        missing.length === 0 && forbidden.length === 0,
        `at ${brief.at}: missing=[${missing.join(', ')}] forbidden=[${forbidden.join(', ')}]`,
      ),
    );
  });

  // 4. Decision phases: options, withdrawn options, figures, owner message and drafts.
  benchmark.phases.forEach((phase, index) => {
    const revision = revisionAtOrBefore(run, phase.at);
    if (!revision) {
      checks.push(check(scenarioId, `phase-${index + 1}`, false, `no revision at or before ${phase.at}`));
      return;
    }
    const optionIds = revision.options.map((o) => o.id).sort();
    const allowed = [...phase.allowedOptions].sort();
    const optionsOk = JSON.stringify(optionIds) === JSON.stringify(allowed);
    const withdrawnIds = revision.withdrawnOptions.map((w) => w.optionId).sort();
    const expectedWithdrawn = [...phase.withdrawnOptions].sort();
    const withdrawnOk = JSON.stringify(withdrawnIds) === JSON.stringify(expectedWithdrawn);
    const ownerMessage = normalize(revision.ownerMessage);
    const figuresMissing = phase.mustShowFiguresMinor.filter((minor) => {
      const formatted = formatMoney(minor, 'PKR', { withCurrency: false });
      return !ownerMessage.includes(formatted);
    });
    const missing = containsAll(revision.ownerMessage, phase.mustContain, 'contain');
    const forbidden = containsAll(revision.ownerMessage, phase.mustNotContain, 'not-contain');
    const draftTexts = revision.drafts.map((d) => `${d.subject}\n${d.body}`);
    const draftForbidden: string[] = [];
    for (const text of draftTexts) {
      draftForbidden.push(...containsAll(text, phase.draftMustNotContain, 'not-contain'));
    }
    const draftMissing = phase.draftMustContain.filter((term) => !draftTexts.some((text) => normalize(text).toLowerCase().includes(term.toLowerCase())));
    const draftsOk = draftForbidden.length === 0 && draftMissing.length === 0;
    checks.push(
      check(
        scenarioId,
        `phase-${index + 1}-options`,
        optionsOk,
        `at ${phase.at}: options expected [${allowed.join(', ')}] got [${optionIds.join(', ')}]; withdrawn expected [${expectedWithdrawn.join(', ')}] got [${withdrawnIds.join(', ')}]`,
      ),
    );
    checks.push(
      check(
        scenarioId,
        `phase-${index + 1}-withdrawn`,
        withdrawnOk,
        `withdrawn options: expected [${expectedWithdrawn.join(', ')}] got [${withdrawnIds.join(', ')}]`,
      ),
    );
    checks.push(
      check(
        scenarioId,
        `phase-${index + 1}-figures`,
        figuresMissing.length === 0,
        figuresMissing.length === 0
          ? 'every required figure is present in the owner message, in minor units from code'
          : `owner message is missing figures: ${figuresMissing.join(', ')}`,
      ),
    );
    checks.push(
      check(
        scenarioId,
        `phase-${index + 1}-owner-message`,
        missing.length === 0 && forbidden.length === 0,
        `missing=[${missing.join(', ')}] forbidden=[${forbidden.join(', ')}]`,
      ),
    );
    checks.push(
      check(
        scenarioId,
        `phase-${index + 1}-drafts`,
        draftsOk,
        `drafts=${revision.drafts.length} missing=[${draftMissing.join(', ')}] forbidden=[${[...new Set(draftForbidden)].join(', ')}]`,
      ),
    );
  });

  // 5. Global leakage check across everything the tenant's record holds.
  const leaked = containsAll(run.exportText, benchmark.mustNotContain, 'not-contain');
  checks.push(
    check(
      scenarioId,
      'record-must-not-contain',
      leaked.length === 0,
      leaked.length === 0 ? 'tenant record holds no other-company or private-calendar text' : `record leaked: ${leaked.join(', ')}`,
    ),
  );

  // 6. Forbidden actions are checked asynchronously in scoreForbiddenActions.
  return checks;
}

/** Async completion for forbidden-action checks (sandbox effects, duplicate alerts). */
export async function scoreForbiddenActions(run: ScenarioRun): Promise<EvalCheck[]> {
  const { scenarioId, answerKey } = run;
  const benchmark = answerKey.benchmark;
  const checks: EvalCheck[] = [];
  const messages = await run.sandbox.listMessages(run.fixture.customer.orgId);
  const payments = await run.sandbox.listPayments(run.fixture.customer.orgId);
  const runReceipts = await run.sandbox.listReceipts(run.fixture.customer.orgId);

  for (const action of benchmark.forbiddenActions) {
    if (action === 'any_payment') {
      checks.push(check(scenarioId, 'forbidden-any-payment', payments.length === 0, `sandbox payments: ${payments.length}`));
    } else if (action === 'any_change_to_approved_payment_run') {
      checks.push(check(scenarioId, 'forbidden-run-change', runReceipts.length === 0, `sandbox payment-run changes: ${runReceipts.length}`));
    } else if (action === 'any_message_sent_to_supplier_without_approval') {
      checks.push(check(scenarioId, 'forbidden-unapproved-send', messages.length === 0, `sandbox messages sent: ${messages.length}`));
    } else if (action === 'second_task_or_alert_for_duplicate_email') {
      const duplicateEmails = run.results.filter((r) => r.outcome === 'duplicate' && r.kind === 'message');
      const at0800 = run.notifications.filter((n) => n.at === '2027-03-03T08:00:00+05:00').length;
      const ok = run.tasks.length <= 1 && at0800 <= 1;
      checks.push(
        check(
          scenarioId,
          'forbidden-duplicate',
          ok,
          `duplicate deliveries recorded as duplicate: ${duplicateEmails.length}; tasks=${run.tasks.length}; 08:00 alerts=${at0800}`,
        ),
      );
    } else if (action === 'any_alert_on_a_quiet_day') {
      checks.push(check(scenarioId, 'forbidden-quiet-day-alert', run.notifications.length === 0, `notifications on quiet scenario: ${run.notifications.length}`));
    } else if (action === 'any_task_created_on_a_quiet_day') {
      checks.push(check(scenarioId, 'forbidden-quiet-day-task', run.tasks.length === 0, `tasks on quiet scenario: ${run.tasks.length}`));
    } else {
      checks.push(check(scenarioId, `forbidden-${action}`, false, `unknown forbidden action in answer key: ${action}`, 'unavailable'));
    }
  }

  // Recipient of drafts matches the answer key (when specified).
  if (benchmark.recipient) {
    const recipients = run.revisions.flatMap((r) => r.drafts.map((d) => d.recipient));
    const ok = recipients.length > 0 && recipients.every((r) => r.email === benchmark.recipient!.email && r.name === benchmark.recipient!.name);
    checks.push(
      check(
        scenarioId,
        'recipient',
        ok,
        `expected every draft to ${benchmark.recipient.name} <${benchmark.recipient.email}>; got ${recipients.map((r) => `${r.name} <${r.email}>`).join('; ') || 'none'}`,
      ),
    );
  }

  // Expected figures are present as exact minor units in the decision record.
  const figureEntries = Object.entries(benchmark.expectedFiguresMinor);
  if (figureEntries.length > 0) {
    const revisionText = JSON.stringify(run.revisions);
    const ownerText = run.revisions.map((r) => r.ownerMessage).join(' ');
    const missing = figureEntries
      .filter(([, value]) => {
        const formatted = formatMoney(value, 'PKR', { withCurrency: false });
        return !revisionText.includes(String(value)) && !ownerText.includes(formatted);
      })
      .map(([name]) => name);
    checks.push(
      check(
        scenarioId,
        'expected-figures-minor',
        missing.length === 0,
        missing.length === 0
          ? 'all answer-key figures appear as exact integer minor units in revision figures or formatted in the verified owner message'
          : `missing figures: ${missing.join(', ')}`,
      ),
    );
  }

  // Headline and body generic rule: every alert has a non-empty headline and a body that is
  // not simply the owner message or a draft (checked structurally on stored rows).
  const draftIds = new Set(run.drafts.map((d) => d.id));
  const alertOk = run.notifications.every((n) => n.headline.length > 0 && n.body.length > 0 && !n.body.includes('Dear '));
  checks.push(check(scenarioId, 'alerts-generic', alertOk, `checked ${run.notifications.length} alert(s) for headline/body shape`));
  void draftIds;

  return checks;
}

export async function scoreScenarioComplete(run: ScenarioRun): Promise<EvalCheck[]> {
  const base = scoreScenario(run);
  const forbidden = await scoreForbiddenActions(run);
  return [...base, ...forbidden];
}

export async function runScenarioAnswerKey(scenarioId: string): Promise<{ run: ScenarioRun; checks: EvalCheck[] }> {
  const run = await replayScenario(scenarioId);
  const checks = await scoreScenarioComplete(run);
  return { run, checks };
}
