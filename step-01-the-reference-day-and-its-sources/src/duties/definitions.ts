import { DutySchema, DutyVersionSchema, type Duty, type DutyVersion } from '../contracts/duties.ts';
import type { CustomerSchema } from '../contracts/fixtures.ts';
import type { RecordStore } from '../records/store.ts';

export const DUTY_IDS = ['morning-brief', 'watch-bills', 'chase-missing', 'keep-close-moving'] as const;
export type DutyId = (typeof DUTY_IDS)[number];

/**
 * Duty definitions as data. The four duties shipped with Ledger Desk's worker:
 * a morning brief, a bill watcher (the reference day), a missing-document chaser that is off
 * unless the owner activates it, and a soft nudge that keeps the month-end close moving.
 * Approval rules never allow a payment or send without the owner's exact approval.
 */
export function buildDutyVersions(customer: CustomerSchema, nowIso: string): DutyVersion[] {
  const ownerId = customer.owner.id;
  const quiet = {
    startHour: customer.quietHours.startHour,
    endHour: customer.quietHours.endHour,
    timezone: customer.timezone,
    urgentOnly: true,
  };
  const noActing = [
    { action: 'send_reply', requiresApproval: true, approverRoles: ['owner' as const] },
    { action: 'change_payment_run', requiresApproval: true, approverRoles: ['owner' as const] },
    { action: 'pay_invoice', requiresApproval: true, approverRoles: ['owner' as const] },
  ];
  const base = {
    orgId: customer.orgId,
    version: 1,
    ownerId,
    targetLevel: 3,
    createdAt: nowIso,
    activatedAt: nowIso,
    activatedBy: ownerId,
  };
  return [
    DutyVersionSchema.parse({
      ...base,
      dutyId: 'morning-brief',
      name: 'Morning brief',
      description: 'One short brief at 07:30 each working day: verified bank balance, payroll due, approved payment run and open close questions. Delivered to the inbox, never as an alert.',
      scope: { sources: ['bank', 'calendar', 'documents', 'mail'], description: 'Balances, payroll calendar, approved payment run, close questions and public calendar entries.' },
      schedule: { kind: 'daily', time: '07:30', workingDaysOnly: true, timezone: customer.timezone },
      events: ['schedule'],
      quietHours: quiet,
      approvalRules: noActing,
      stopConditions: ['owner pauses the duty', 'owner disconnects the bank feed', 'owner stop record'],
      maturity: { level: 3, evidence: 'Reference day briefs on 1, 2, 3 and 11 March passed answer-key checks.', next: 'Measure how often the brief is opened before 09:00.' },
      plainLanguage:
        'Each working morning at 07:30 I read the latest bank balance, the public calendar, the approved payment run and the open close questions, and leave one brief in your inbox. I never send an alert for the brief, and I never show private calendar entries.',
    }),
    DutyVersionSchema.parse({
      ...base,
      dutyId: 'watch-bills',
      name: 'Watch bills',
      description: 'Watch incoming supplier mail and the bank feed. When a supplier demands earlier payment, check it against the approved payment run, the bank balance and the payroll rule, then prepare options and a draft reply for the owner.',
      scope: { sources: ['mail', 'bank', 'documents', 'calendar'], description: 'Supplier email, the approved payment run, invoices, cash forecast and the bank feed.' },
      schedule: { kind: 'event', workingDaysOnly: true, timezone: customer.timezone },
      events: ['mail', 'bank', 'document', 'restart'],
      quietHours: quiet,
      approvalRules: noActing,
      stopConditions: ['owner pauses the duty', 'owner disconnect of mail or bank', 'owner stop record', 'spending limit reached'],
      maturity: { level: 3, evidence: 'Reference day: 2 options at 08:00, withdrawn and replaced by 1 option at 08:30, one task, two alerts, no send or payment.', next: 'Measure accepted recommendations per task.' },
      plainLanguage:
        'When a supplier email or bank transaction arrives, I check it once. If a supplier asks to be paid earlier than the approved run, I check the bank balance and payroll by code, prepare options with a draft reply, and ask you before anything is sent or paid. Routine mail is recorded and ignored.',
    }),
    DutyVersionSchema.parse({
      ...base,
      dutyId: 'chase-missing',
      name: 'Chase missing documents',
      description: 'Draft a polite reminder to a supplier when an expected invoice or receipt is missing. A narrow standing grant may cover reminders; no grant ever covers payments.',
      scope: { sources: ['mail', 'documents'], description: 'Supplier mail and invoice documents.' },
      schedule: { kind: 'event_and_daily', time: '09:00', workingDaysOnly: true, timezone: customer.timezone },
      events: ['mail', 'document', 'schedule'],
      quietHours: quiet,
      approvalRules: noActing,
      stopConditions: ['owner pauses the duty', 'owner stops the duty', 'owner revokes the standing grant'],
      maturity: { level: 2, evidence: 'Draft-only; messages are never approvals and a supplier reply cannot close the item.', next: 'Run in shadow mode for a month and count accurate chases.' },
      plainLanguage:
        'When an expected supplier document is missing, I prepare a short reminder for you. If you have given a written standing grant for reminders on this duty only, I may send that reminder through the sandbox; you can revoke it at any time.',
    }),
    DutyVersionSchema.parse({
      ...base,
      dutyId: 'keep-close-moving',
      name: 'Keep close moving',
      description: 'Watch the month-end close checklist and remind the owner of open questions before the close deadline.',
      scope: { sources: ['documents', 'calendar'], description: 'Close questions and the close deadline calendar.' },
      schedule: { kind: 'daily', time: '16:00', workingDaysOnly: true, timezone: customer.timezone },
      events: ['schedule', 'document'],
      quietHours: quiet,
      approvalRules: noActing,
      stopConditions: ['owner pauses the duty', 'the close deadline passes'],
      maturity: { level: 2, evidence: 'Close questions appear in every morning brief while open.', next: 'Measure close questions resolved before the deadline.' },
      plainLanguage:
        'I look at the open close questions and the close deadline calendar. While a question is open I include it in your morning brief; I do not message anyone or change the books.',
    }),
  ];
}

/** Idempotently writes the four duties and their first version. Existing duties are left untouched. */
export async function ensureDuties(store: RecordStore, customer: CustomerSchema, nowIso: string): Promise<Duty[]> {
  const versions = buildDutyVersions(customer, nowIso);
  const duties: Duty[] = [];
  for (const version of versions) {
    const existing = await store.get<Duty>('duties', customer.orgId, version.dutyId);
    if (existing) {
      duties.push(existing);
      continue;
    }
    const duty: Duty = DutySchema.parse({
      id: version.dutyId,
      orgId: customer.orgId,
      name: version.name,
      status: 'active',
      currentVersion: version.version,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const tx = store.transaction(customer.orgId);
    tx.put('duties', duty.id, duty);
    tx.put('duty_versions', `${duty.id}:v${version.version}`, version);
    tx.put('duty_audit', `${duty.id}:created:${nowIso}`, {
      id: `${duty.id}:created:${nowIso}`,
      orgId: customer.orgId,
      dutyId: duty.id,
      at: nowIso,
      actorId: version.ownerId,
      action: 'created',
      toVersion: 1,
      note: 'Duty created from the Ledger Desk definition.',
    });
    await tx.commit();
    duties.push(duty);
  }
  return duties;
}

export async function getDuty(store: RecordStore, orgId: string, dutyId: string): Promise<Duty | null> {
  return store.get<Duty>('duties', orgId, dutyId);
}

export async function getDutyVersion(store: RecordStore, orgId: string, dutyId: string, version: number): Promise<DutyVersion | null> {
  return store.get<DutyVersion>('duty_versions', orgId, `${dutyId}:v${version}`);
}
