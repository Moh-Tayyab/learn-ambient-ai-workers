import { replayScenario, scoreScenarioComplete } from '../evals/scorer.ts';
import { BUILT_FIXTURES } from '../src/sources/fixture-data.generated.ts';
import type { OutboundRequestRow } from '../src/contracts/models.ts';

const args = process.argv.slice(2);
const summaryOnly = args.includes('--summary');
const requested = args.filter((a: string) => !a.startsWith('--'));
const scenarioIds = requested.length > 0 ? requested : Object.keys(BUILT_FIXTURES.scenarios);

function heading(text: string): void {
  console.log(`\n${'='.repeat(78)}\n${text}\n${'='.repeat(78)}`);
}

function sub(text: string): void {
  console.log(`\n-- ${text}`);
}

function timeOf(iso: string): string {
  const m = /T(\d{2}:\d{2})/.exec(iso);
  return m ? m[1]! : iso;
}

for (const scenarioId of scenarioIds) {
  if (!BUILT_FIXTURES.scenarios[scenarioId]) {
    console.error(`Unknown scenario: ${scenarioId}. Known: ${Object.keys(BUILT_FIXTURES.scenarios).join(', ')}`);
    process.exitCode = 1;
    continue;
  }

  const run = await replayScenario(scenarioId);
  const orgId = run.fixture.customer.orgId;
  const checks = await scoreScenarioComplete(run);
  const failedChecks = checks.filter((c) => !c.passed);

  heading(`${scenarioId} — ${run.fixture.customer.name} (${orgId})`);
  console.log(
    `startedAt=${run.fixture.startedAt} timelineItems=${run.fixture.timeline.length} ` +
      `drafts=${run.drafts.length} answerKey=${failedChecks.length === 0 ? 'PASS' : 'FAIL'} (${checks.length - failedChecks.length}/${checks.length})`,
  );

  sub('Timeline outcomes');
  // Collapse long runs of identical routine outcomes so the decision timeline stays readable.
  const groups: Array<{ first: string; last: string; kind: string; outcome: string; sourceIds: string[]; detail: string }> = [];
  for (const result of run.results) {
    const last = groups[groups.length - 1];
    if (last && last.kind === result.kind && last.outcome === result.outcome) {
      last.last = result.at;
      last.sourceIds.push(result.sourceId);
      if (result.detail) last.detail = result.detail;
    } else {
      groups.push({ first: result.at, last: result.at, kind: result.kind, outcome: result.outcome, sourceIds: [result.sourceId], detail: result.detail ?? '' });
    }
  }
  for (const group of groups) {
    const count = group.sourceIds.length;
    const range = group.first === group.last ? timeOf(group.first) : `${timeOf(group.first)}–${timeOf(group.last)}`;
    const sources = count === 1 ? group.sourceIds[0]! : `${group.sourceIds[0]} … ${group.sourceIds[count - 1]} x${count}`;
    const detail = group.detail && !summaryOnly ? ` — ${group.detail}` : '';
    console.log(`${range.padEnd(11)} ${group.kind.padEnd(15)} ${sources.padEnd(44)} ${group.outcome}${detail}`);
  }

  sub(`Tasks (${run.tasks.length})`);
  for (const task of run.tasks) {
    console.log(`task ${task.id} status=${task.status} revision=${task.revision} title="${task.title}" invoice=${task.invoiceNumber ?? '-'}`);
    const revisions = run.revisions.filter((r) => r.taskId === task.id);
    for (const revision of revisions) {
      console.log(`\n  [revision ${revision.revision}] hash=${revision.revisionHash.slice(0, 12)}… createdAt=${revision.createdAt}`);
      console.log(`  ownerMessage: ${summaryOnly ? revision.ownerMessage.split('\n')[0] : revision.ownerMessage.replace(/\n/g, '\n               ')}`);
      console.log('  options:');
      for (const option of revision.options) {
        console.log(`    - ${option.id} | ${option.label}${option.parameters?.amountMinor !== undefined ? ` | amountMinor=${option.parameters.amountMinor}` : ''}`);
      }
      if (revision.withdrawnOptions.length > 0) {
        console.log(`  withdrawn: ${revision.withdrawnOptions.map((w) => `${w.optionId} (${w.reason})`).join('; ')}`);
      }
      if (revision.flags.length > 0) console.log(`  flags: ${revision.flags.join(', ')}`);
      for (const draft of revision.drafts) {
        console.log(`  draft ${draft.id}`);
        console.log(`    to: ${draft.recipient.name} <${draft.recipient.email}>`);
        console.log(`    subject: ${draft.subject}`);
        if (!summaryOnly) console.log(`    body:\n${draft.body.split('\n').map((l) => `      ${l}`).join('\n')}`);
      }
    }
  }

  sub(`Morning briefs (${run.briefs.length})`);
  for (const brief of run.briefs) {
    console.log(`brief ${brief.id} at=${brief.at} notification=${brief.notification}`);
    if (!summaryOnly) console.log(brief.body.split('\n').map((l) => `  ${l}`).join('\n'));
  }

  sub(`Notifications / alerts (${run.notifications.length})`);
  for (const n of run.notifications) {
    console.log(`at=${n.at} channel=${n.channel} task=${n.taskId} headline="${n.headline}" body="${n.body}"`);
  }

  sub('Model calls (outbound_requests)');
  const rows = await run.store.list<OutboundRequestRow>('outbound_requests', orgId);
  const byProvider = new Map<string, { ok: number; refused: number; zeroByteRefusals: number; costMicros: number; tokensIn: number; tokensOut: number; errors: Record<string, number> }>();
  for (const row of rows) {
    const key = `${row.provider}`;
    const entry = byProvider.get(key) ?? { ok: 0, refused: 0, zeroByteRefusals: 0, costMicros: 0, tokensIn: 0, tokensOut: 0, errors: {} };
    if (row.status === 'ok') entry.ok += 1;
    if (row.status === 'refused') {
      entry.refused += 1;
      if (row.payloadBytes === 0) entry.zeroByteRefusals += 1;
      const code = row.errorCode ?? 'unknown';
      entry.errors[code] = (entry.errors[code] ?? 0) + 1;
    }
    entry.costMicros += row.costMicros ?? 0;
    entry.tokensIn += row.tokensIn ?? 0;
    entry.tokensOut += row.tokensOut ?? 0;
    byProvider.set(key, entry);
  }
  for (const [provider, entry] of byProvider) {
    const errors = Object.entries(entry.errors).map(([k, v]) => `${k}=${v}`).join(',');
    console.log(
      `${provider}: ok=${entry.ok} refused=${entry.refused} (zeroByte=${entry.zeroByteRefusals}) ` +
        `costMicros=${entry.costMicros} tokens=${entry.tokensIn}/${entry.tokensOut}${errors ? ` refusedCodes={${errors}}` : ''}`,
    );
  }

  sub('Business record and side effects');
  const activity = await run.store.list('activity', orgId);
  const approvals = run.approvals.length;
  const decisions = run.decisions.length;
  const outboundMessages = await run.sandbox.listMessages(orgId);
  const outboundPayments = await run.sandbox.listPayments(orgId);
  const runChanges = await run.sandbox.listReceipts(orgId);
  console.log(
    `activity=${activity.length} approvals=${approvals} decisions=${decisions} ` +
      `sandboxMessages=${outboundMessages.length} sandboxPayments=${outboundPayments.length} sandboxRunChanges=${runChanges.length}`,
  );
  for (const d of run.decisions) console.log(`  decision ${d.decision} at=${d.at} actor=${d.actorId} option=${d.optionId ?? '-'} note="${d.note ?? ''}"`);

  sub('Answer-key checks');
  for (const c of checks) console.log(`  ${c.passed ? 'PASS' : 'FAIL'} ${c.id.replace(`${scenarioId}:`, '')} [${c.evidence}]${c.passed ? '' : ` — ${c.detail}`}`);
}
