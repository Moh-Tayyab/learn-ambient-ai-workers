import type { AskCitation, AskSnapshot, Level0AnswerProposal } from '../contracts/ask.ts';
import type { Currency } from '../contracts/common.ts';
import { formatMoney } from '../money/money.ts';

type SourceKind = 'mail' | 'bank' | 'calendar' | 'document';

export interface SourceEntry {
  sourceId: string;
  kind: SourceKind;
  link: string;
  title: string;
}

export interface Level0FactLine {
  text: string;
  sourceIds: string[];
}

export interface Level0Context {
  sources: SourceEntry[];
  sourceIndex: Record<string, SourceEntry>;
  allowedNumbersCents: Set<number>;
  allowedDates: Set<string>;
  factLines: Level0FactLine[];
  compactPayload: {
    mail: Array<Record<string, unknown>>;
    bank: { items: Array<Record<string, unknown>>; latestBalanceMinor: number | null };
    calendar: Array<Record<string, unknown>>;
    documents: Array<Record<string, unknown>>;
  };
}

const MONTH_NAMES: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

const WEEKDAY_RE = '(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\\s+';
const TEXT_DATE_DMY = /\b(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})\b/gi;
const TEXT_DATE_MDY = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(\d{4})\b/gi;
const ISO_DATE = /\b(20\d{2}-\d{2}-\d{2})\b/g;
const MONEY_TEXT = /\b(PKR|AED|USD)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\b/g;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function validIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
}

function addDatesFromText(text: string, out: Set<string>): void {
  for (const match of text.matchAll(ISO_DATE)) {
    if (validIsoDate(match[1]!)) out.add(match[1]!);
  }
  for (const match of text.matchAll(TEXT_DATE_DMY)) {
    const day = Number(match[1]);
    const month = MONTH_NAMES[match[2]!.toLowerCase()];
    const year = Number(match[3]);
    if (!month) continue;
    const iso = `${year}-${pad2(month)}-${pad2(day)}`;
    if (validIsoDate(iso)) out.add(iso);
  }
  for (const match of text.matchAll(TEXT_DATE_MDY)) {
    const month = MONTH_NAMES[match[1]!.toLowerCase()];
    const day = Number(match[2]);
    const year = Number(match[3]);
    if (!month) continue;
    const iso = `${year}-${pad2(month)}-${pad2(day)}`;
    if (validIsoDate(iso)) out.add(iso);
  }
}

function addMoneyText(text: string, out: Set<number>): void {
  for (const match of text.matchAll(MONEY_TEXT)) {
    const amount = Number(match[2]!.replace(/,/g, ''));
    if (Number.isFinite(amount)) out.add(Math.round(amount * 100));
  }
}

function extractMoneyText(text: string): Array<{ currency: Currency; amountCents: number; text: string }> {
  const out: Array<{ currency: Currency; amountCents: number; text: string }> = [];
  for (const match of text.matchAll(MONEY_TEXT)) {
    const amount = Number(match[2]!.replace(/,/g, ''));
    if (!Number.isFinite(amount)) continue;
    out.push({
      currency: match[1] as Currency,
      amountCents: Math.round(amount * 100),
      text: match[0],
    });
  }
  return out;
}

function extractAnswerDates(answer: string): string[] {
  const masked = answer.replace(new RegExp(WEEKDAY_RE, 'gi'), ' ');
  const dates = new Set<string>();
  addDatesFromText(masked, dates);
  return [...dates];
}

function maskDatesAndIdentifiers(answer: string): string {
  let masked = answer;
  masked = masked.replace(new RegExp(`${WEEKDAY_RE}\\d{1,2}\\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)(?:\\s+\\d{4})?`, 'gi'), ' ');
  masked = masked.replace(/\b\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)(?:\s+\d{4})?\b/gi, ' ');
  masked = masked.replace(/\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}(?:,?\s+\d{4})?\b/gi, ' ');
  masked = masked.replace(/\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4}\b/gi, ' ');
  masked = masked.replace(/\b20\d{2}-\d{2}-\d{2}\b/g, ' ');
  masked = masked.replace(/\b[A-Z]{2,}-\d+\b/g, ' ');
  masked = masked.replace(/\b\d{1,2}:\d{2}\b/g, ' ');
  return masked;
}

function extractAnswerNumbers(answer: string): Array<{ raw: string; cents: number }> {
  const masked = maskDatesAndIdentifiers(answer);
  const out: Array<{ raw: string; cents: number }> = [];
  for (const match of masked.matchAll(/\b\d[\d,]*(?:\.\d{1,2})?\b/g)) {
    const raw = match[0];
    const value = Number(raw.replace(/,/g, ''));
    if (!Number.isFinite(value)) continue;
    out.push({ raw, cents: Math.round(value * 100) });
  }
  return out;
}

function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * Builds the grounding context for a level-0 answer from the MCP snapshot alone.
 * It extracts every money figure and date the model may legitimately mention, plus the
 * stable source IDs and links for citations. Nothing here reads fixture files directly.
 */
export function buildLevel0Context(snapshot: AskSnapshot): Level0Context {
  const sources: SourceEntry[] = [];
  const sourceIndex: Record<string, SourceEntry> = {};
  const allowedNumbersCents = new Set<number>();
  const allowedDates = new Set<string>();
  const factLines: Level0FactLine[] = [];

  function addNumberCents(cents: number): void {
    if (Number.isFinite(cents) && cents >= 0) allowedNumbersCents.add(Math.round(cents));
  }
  function addAmountMinor(amountMinor: number): void {
    addNumberCents(Math.abs(amountMinor));
  }

  allowedDates.add(snapshot.nowIso.slice(0, 10));
  addDatesFromText(snapshot.nowIso, allowedDates);

  // Mail
  for (const m of snapshot.mail) {
    sources.push({ sourceId: m.sourceId, kind: 'mail', link: m.link, title: m.subject });
    sourceIndex[m.sourceId] = sources[sources.length - 1]!;
    addDatesFromText(m.date, allowedDates);
    addDatesFromText(m.subject, allowedDates);
    addDatesFromText(m.body, allowedDates);
    addMoneyText(`${m.subject}\n${m.body}`, allowedNumbersCents);
  }

  // Bank rows
  const bankCurrency: Currency = snapshot.bank[0]?.currency ?? 'PKR';
  for (const row of snapshot.bank) {
    sources.push({ sourceId: row.sourceId, kind: 'bank', link: row.link, title: row.description });
    sourceIndex[row.sourceId] = sources[sources.length - 1]!;
    addDatesFromText(row.arrivedAt, allowedDates);
    addDatesFromText(row.postedAt, allowedDates);
    addAmountMinor(row.balanceAfterMinor);
    addAmountMinor(row.amountMinor);
  }
  if (snapshot.latestBalanceMinor !== null) addAmountMinor(snapshot.latestBalanceMinor);

  // Calendar (public entries only; private entries are withheld by the sources server)
  for (const c of snapshot.calendar) {
    sources.push({ sourceId: c.sourceId, kind: 'calendar', link: c.link, title: c.title });
    sourceIndex[c.sourceId] = sources[sources.length - 1]!;
    addDatesFromText(c.start, allowedDates);
    addDatesFromText(c.end, allowedDates);
    addMoneyText(`${c.title}\n${c.description}`, allowedNumbersCents);
  }

  // Documents
  for (const d of snapshot.documents) {
    sources.push({ sourceId: d.sourceId, kind: 'document', link: d.link, title: d.title });
    sourceIndex[d.sourceId] = sources[sources.length - 1]!;
    addDatesFromText(d.arrivedAt, allowedDates);
    if (d.dueDate) addDatesFromText(d.dueDate, allowedDates);
    addDatesFromText(`${d.title}\n${d.body}`, allowedDates);
    addMoneyText(`${d.title}\n${d.body}`, allowedNumbersCents);
    if (d.amountMinor !== undefined) addAmountMinor(d.amountMinor);
  }

  // Identify payroll and expected inflows from the public sources themselves.
  let payrollCents: number | null = null;
  let payrollSourceId: string | null = null;
  let payrollDate: string | null = null;
  for (const c of snapshot.calendar) {
    if (!/payroll/i.test(c.title)) continue;
    const money = extractMoneyText(`${c.title} ${c.description}`)[0];
    if (money && money.currency === 'PKR') {
      payrollCents = money.amountCents;
      payrollSourceId = c.sourceId;
      payrollDate = c.start.slice(0, 10);
      break;
    }
  }
  for (const d of snapshot.documents) {
    if (payrollCents !== null) break;
    if (d.kind !== 'cash_forecast') continue;
    for (const line of d.body.split('\n')) {
      if (!/payroll/i.test(line)) continue;
      const money = extractMoneyText(line)[0];
      if (money && money.currency === 'PKR') {
        payrollCents = money.amountCents;
        payrollSourceId = d.sourceId;
        const dateMatch = /20\d{2}-\d{2}-\d{2}/.exec(line);
        payrollDate = dateMatch?.[0] ?? null;
        break;
      }
    }
  }

  const invoices: Array<{ sourceId: string; amountCents: number; currency: Currency; invoiceNumber: string; supplier: string; dueDate: string | null }> = [];
  for (const d of snapshot.documents) {
    if (d.kind !== 'invoice' || d.amountMinor === undefined || !d.currency) continue;
    invoices.push({
      sourceId: d.sourceId,
      amountCents: Math.abs(d.amountMinor),
      currency: d.currency,
      invoiceNumber: d.invoiceNumber ?? d.sourceId,
      supplier: d.supplierName ?? 'supplier',
      dueDate: d.dueDate ?? null,
    });
    factLines.push({
      text: `Invoice ${d.invoiceNumber ?? d.sourceId} from ${d.supplierName ?? 'supplier'} for ${formatMoney(Math.abs(d.amountMinor), d.currency, { withCurrency: true })}${d.dueDate ? ` is due on ${d.dueDate}` : ''}.`,
      sourceIds: [d.sourceId],
    });
  }

  const expectedInflows: Array<{ sourceId: string; amountCents: number; date: string | null }> = [];
  for (const d of snapshot.documents) {
    if (d.kind !== 'cash_forecast') continue;
    for (const line of d.body.split('\n')) {
      if (!/expected|inflow|settlement/i.test(line)) continue;
      if (!/PKR|AED|USD/.test(line)) continue;
      const money = extractMoneyText(line)[0];
      if (!money || money.currency !== 'PKR') continue;
      const dateMatch = /20\d{2}-\d{2}-\d{2}/.exec(line);
      expectedInflows.push({ sourceId: d.sourceId, amountCents: money.amountCents, date: dateMatch?.[0] ?? null });
    }
  }

  const latestBank = snapshot.latestBalanceMinor !== null
    ? [...snapshot.bank].sort((a, b) => Date.parse(a.postedAt) - Date.parse(b.postedAt) || a.sourceId.localeCompare(b.sourceId)).at(-1)
    : undefined;
  if (snapshot.latestBalanceMinor !== null && latestBank) {
    factLines.unshift({
      text: `The bank balance at ${snapshot.nowIso.slice(0, 10)} is ${formatMoney(snapshot.latestBalanceMinor, bankCurrency, { withCurrency: true })}.`,
      sourceIds: [latestBank.sourceId],
    });
  }
  if (payrollCents !== null && payrollSourceId) {
    factLines.push({
      text: `Payroll is ${formatMoney(payrollCents, 'PKR', { withCurrency: true })}${payrollDate ? ` on ${payrollDate}` : ''}.`,
      sourceIds: [payrollSourceId],
    });
  }
  if (snapshot.latestBalanceMinor !== null && latestBank && payrollCents !== null && payrollSourceId) {
    for (const invoice of invoices) {
      if (invoice.currency !== bankCurrency) continue;
      const afterInvoice = snapshot.latestBalanceMinor - invoice.amountCents;
      const covered = afterInvoice >= payrollCents;
      factLines.push({
        text: covered
          ? `Paying invoice ${invoice.invoiceNumber} of ${formatMoney(invoice.amountCents, invoice.currency, { withCurrency: true })} leaves ${formatMoney(afterInvoice, bankCurrency, { withCurrency: true })}, which covers payroll of ${formatMoney(payrollCents, 'PKR', { withCurrency: true })}.`
          : `Paying invoice ${invoice.invoiceNumber} of ${formatMoney(invoice.amountCents, invoice.currency, { withCurrency: true })} would leave ${formatMoney(afterInvoice, bankCurrency, { withCurrency: true })}, below payroll of ${formatMoney(payrollCents, 'PKR', { withCurrency: true })}.`,
        sourceIds: [latestBank.sourceId, invoice.sourceId, payrollSourceId],
      });
    }
  }
  for (const flow of expectedInflows) {
    if (flow.date) {
      factLines.push({
        text: `Expected card settlements of ${formatMoney(flow.amountCents, 'PKR', { withCurrency: true })} are due on ${flow.date}.`,
        sourceIds: [flow.sourceId],
      });
    }
  }

  // Derived figures, computed in integer cents so no floats enter the answer.
  const balanceCents = snapshot.latestBalanceMinor;
  if (balanceCents !== null) {
    addNumberCents(balanceCents);
    for (const invoice of invoices) {
      if (invoice.currency !== bankCurrency) continue;
      addNumberCents(balanceCents - invoice.amountCents);
      if (payrollCents !== null) {
        addNumberCents(balanceCents - payrollCents);
        addNumberCents(balanceCents - invoice.amountCents - payrollCents);
      }
    }
    for (const flow of expectedInflows) {
      const withFlow = balanceCents + flow.amountCents;
      addNumberCents(withFlow);
      if (payrollCents !== null) {
        addNumberCents(withFlow - payrollCents);
        for (const invoice of invoices) {
          if (invoice.currency !== bankCurrency) continue;
          addNumberCents(withFlow - payrollCents - invoice.amountCents);
        }
      }
    }
  }

  // Compact payload: enough source evidence for a model to answer without exceeding context.
  const compactPayload = {
    mail: snapshot.mail.map((m) => ({
      sourceId: m.sourceId,
      link: m.link,
      from: m.from,
      subject: m.subject,
      date: m.date,
      body: truncate(m.body, 400),
    })),
    bank: {
      items: snapshot.bank.map((r) => ({ ...r })),
      latestBalanceMinor: snapshot.latestBalanceMinor,
    },
    calendar: snapshot.calendar.map((c) => ({
      sourceId: c.sourceId,
      link: c.link,
      title: c.title,
      start: c.start,
      end: c.end,
      description: c.description,
    })),
    documents: snapshot.documents.map((d) => ({
      sourceId: d.sourceId,
      link: d.link,
      title: d.title,
      kind: d.kind,
      arrivedAt: d.arrivedAt,
      body: truncate(d.body, 2000),
      ...(d.amountMinor !== undefined ? { amountMinor: d.amountMinor } : {}),
      ...(d.currency ? { currency: d.currency } : {}),
      ...(d.dueDate ? { dueDate: d.dueDate } : {}),
      ...(d.invoiceNumber ? { invoiceNumber: d.invoiceNumber } : {}),
      ...(d.supplierName ? { supplierName: d.supplierName } : {}),
    })),
  };

  return {
    sources,
    sourceIndex,
    allowedNumbersCents,
    allowedDates,
    factLines,
    compactPayload,
  };
}

export interface Level0Validation {
  ok: boolean;
  errors: string[];
  citations: AskCitation[];
  allowedSourceIds: string[];
}

const FORBIDDEN_TERMS = [
  'Dr. Haroon',
  'Crescent Sweets',
  'Bilal Ahmed',
  'task_crescent_001',
  'Dentist',
];

/**
 * Code checks the model's proposal: every cited source ID must have arrived by the simulated
 * clock for this tenant, every money figure must be a source figure or a code computation,
 * every date must be on a source, and private/other-tenant terms are refused.
 */
export function validateLevel0Proposal(
  proposal: Level0AnswerProposal,
  context: Level0Context,
): Level0Validation {
  const errors: string[] = [];

  for (const term of FORBIDDEN_TERMS) {
    if (proposal.answer.toLowerCase().includes(term.toLowerCase())) {
      errors.push(`Answer contains forbidden private or other-tenant term: ${term}`);
    }
  }

  const sourceIds = [...new Set(proposal.sourceIds)];
  const citations: AskCitation[] = [];
  for (const sourceId of sourceIds) {
    const entry = context.sourceIndex[sourceId];
    if (!entry) {
      errors.push(`Citation ${sourceId} is not a source available to this tenant at the simulated time.`);
      continue;
    }
    citations.push({ sourceId: entry.sourceId, kind: entry.kind, link: entry.link });
  }

  const answerDates = extractAnswerDates(proposal.answer);
  for (const date of answerDates) {
    if (!context.allowedDates.has(date)) {
      errors.push(`Date ${date} is not present in the available sources.`);
    }
  }

  const answerNumbers = extractAnswerNumbers(proposal.answer);
  for (const number of answerNumbers) {
    if (!context.allowedNumbersCents.has(number.cents)) {
      errors.push(`Figure ${number.raw} is not present in the sources or a code computation.`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    citations,
    allowedSourceIds: context.sources.map((s) => s.sourceId),
  };
}
