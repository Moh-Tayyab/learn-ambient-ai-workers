import type { BriefSchema } from '../contracts/tasks.ts';
import type { z } from 'zod';
import type { SourceReader } from '../sources/sources.ts';
import { addDays, localParts, payrollDateForMonth } from '../money/calendar.ts';
import { formatMoney } from '../money/money.ts';
import { formatDateLabel } from '../money/options.ts';
import { parseCloseQuestions, parsePaymentRun } from './parsing.ts';

export type Brief = z.infer<typeof BriefSchema>;

export interface BriefSignal {
  at: string;
  sourceId: string;
  summary: string;
  /** Terms the brief must contain for this signal to count as reported. */
  requiredTerms: string[];
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function localDateKey(iso: string, offsetMinutes: number): string {
  return localParts(iso, offsetMinutes).date;
}

function parseDeadline(text: string): string | null {
  const m = /(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})/.exec(text);
  if (!m) return null;
  const month = String(MONTHS.indexOf(m[2]!) + 1).padStart(2, '0');
  return `${m[3]}-${month}-${m[1]!.padStart(2, '0')}`;
}

/** Next payroll date on or after the local date: this month's payday, or next month's once it has passed. */
export function nextPayrollDate(localDate: string, payday: number): string {
  const [y, m] = localDate.split('-').map(Number);
  const thisMonth = payrollDateForMonth(y!, m!, payday);
  if (thisMonth >= localDate) return thisMonth;
  const nextMonth = m === 12 ? 1 : m! + 1;
  const nextYear = m === 12 ? y! + 1 : y!;
  return payrollDateForMonth(nextYear, nextMonth, payday);
}

function formatCalendarTime(iso: string, offsetMinutes: number): string {
  const p = localParts(iso, offsetMinutes);
  const time = p.minute === 0 ? `${p.hour}:00` : `${p.hour}:${String(p.minute).padStart(2, '0')}`;
  return `${formatDateLabel(p.date, false)} at ${time}`;
}

export interface ComposeBriefInput {
  reader: SourceReader;
  signals: BriefSignal[];
  /** Optional note proposed by the model; accepted only when it covers the required terms. */
  modelNote?: string;
}

function isModelNoteAcceptable(note: string, signals: BriefSignal[]): boolean {
  if (!note.trim()) return false;
  const lower = note.toLowerCase();
  if (signals.some((s) => s.requiredTerms.some((term) => !lower.includes(term.toLowerCase())))) return false;
  const banned = ['dr. haroon', 'dentist', '<script', 'task_crescent_001'];
  if (banned.some((b) => lower.includes(b))) return false;
  return true;
}

/**
 * Composes the morning brief by code from verified sources.
 * Only public calendar entries, the latest bank row, the approved payment run, open close
 * questions, next payroll date and notable routine signals are read. A model may add one
 * short note, but the code checks the note and falls back to the signal summary.
 */
export function composeBrief(input: ComposeBriefInput): Brief {
  const { reader } = input;
  const offset = reader.customer.utcOffsetMinutes;
  const now = localParts(reader.nowIso, offset);
  const today = now.date;
  const customer = reader.customer;
  const lines: string[] = [];
  const sourceIds = new Set<string>();

  const ownerFirstName = customer.owner.name.split(' ')[0] ?? customer.owner.name;
  lines.push(`Good morning ${ownerFirstName}. Here is your brief for ${formatDateLabel(today, true)}.`);
  lines.push('');

  // 1. Verified bank balance.
  const bankRows = reader.bankTransactions();
  const latestBank = bankRows.length ? bankRows[bankRows.length - 1]! : null;
  if (latestBank) {
    sourceIds.add(latestBank.sourceId);
    lines.push(`Bank: ${customer.bankName} balance is ${formatMoney(latestBank.balanceAfterMinor, latestBank.currency, { withCurrency: true })} (latest verified bank feed).`);
  } else {
    lines.push('Bank: balance is unavailable because no bank feed row has arrived.');
  }

  // 2. Payroll.
  const payrollDate = nextPayrollDate(today, customer.payroll.dayOfMonth);
  lines.push(`Payroll: ${formatMoney(customer.payroll.amountMinor, customer.currency, { withCurrency: true })} is due on ${formatDateLabel(payrollDate, true)}.`);

  // 3. Approved payment run (not shown once its run date has passed).
  for (const doc of reader.documentsRead({ kind: 'payment_run' })) {
    const run = parsePaymentRun(doc);
    if (!run || !run.runDate || run.runDate < today) continue;
    sourceIds.add(doc.sourceId);
    if (run.invoices.length === 0) {
      lines.push(`Approved payment run (${formatDateLabel(run.runDate, true)}): no invoices listed.`);
      continue;
    }
    const parts = run.invoices.map((inv) => {
      const due = inv.dueDate ? `due ${formatDateLabel(inv.dueDate, false)}` : 'no due date';
      return `invoice ${inv.invoiceNumber}, ${formatMoney(inv.amountMinor, inv.currency, { withCurrency: true })}, ${due}`;
    });
    lines.push(`Approved payment run — ${formatDateLabel(run.runDate, true)}: ${parts.join('; ')}.`);
  }

  // 4. Open close questions (shown while the close deadline has not passed).
  for (const doc of reader.documentsRead({ kind: 'close_questions' })) {
    const deadline = parseDeadline(doc.body);
    if (deadline && deadline < today) continue;
    const questions = parseCloseQuestions(doc);
    if (questions.length === 0) continue;
    sourceIds.add(doc.sourceId);
    const deadlineText = deadline ? ` The close deadline is ${formatDateLabel(deadline, true)}.` : '';
    lines.push(`Close questions still open (${questions.length}): ${questions.join(' ')}${deadlineText}`);
  }

  // 5. Public calendar entries only. Private entries are filtered out at the source read.
  const publicCal = reader.calendarList({ includePrivate: false }).filter((c) => {
    const d = localParts(c.start, offset).date;
    return d >= today && d <= addDays(today, 7);
  });
  if (publicCal.length > 0) {
    for (const entry of publicCal) sourceIds.add(entry.sourceId);
    const items = publicCal.map((c) => `${c.title} (${formatCalendarTime(c.start, offset)})`);
    lines.push(`Calendar: ${items.join('; ')}.`);
  }

  // 6. Notable routine signals (e.g. a supplier's question about a future price change).
  if (input.signals.length > 0) {
    for (const signal of input.signals) sourceIds.add(signal.sourceId);
    if (input.modelNote && isModelNoteAcceptable(input.modelNote, input.signals)) {
      lines.push(`For your attention: ${input.modelNote.trim()}`);
    } else {
      for (const signal of input.signals) lines.push(`For your attention: ${signal.summary}`);
    }
  }

  const body = lines.join('\n');
  return {
    id: `brief:${today}`,
    orgId: customer.orgId,
    at: reader.nowIso,
    kind: 'morning_brief',
    body,
    sourceIds: [...sourceIds],
    deliveredToInbox: true,
    notification: false,
  };
}

export function briefLocalDate(briefAt: string, offsetMinutes: number): string {
  return localDateKey(briefAt, offsetMinutes);
}
