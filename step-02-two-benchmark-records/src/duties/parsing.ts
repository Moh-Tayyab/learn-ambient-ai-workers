import type { Currency } from '../contracts/common.ts';
import type { FixtureDocument } from '../contracts/fixtures.ts';
import { parseMajorToMinorExact } from '../money/money.ts';
import type { ScheduledFlow } from '../money/projection.ts';

export interface PaymentRunInvoice {
  invoiceNumber: string;
  supplierId: string;
  amountMinor: number;
  currency: Currency;
  dueDate: string;
}

export interface PaymentRunInfo {
  runId: string;
  runDate: string;
  status: string;
  approvedBy?: string;
  approvedAt?: string;
  invoices: PaymentRunInvoice[];
  sourceId: string;
}

/** Parse the approved payment run CSV document. Values come from the document, never from a model. */
export function parsePaymentRun(doc: FixtureDocument): PaymentRunInfo | null {
  const lines = doc.body
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  let runId = doc.metadata.runId ?? '';
  let runDate = doc.metadata.runDate ?? '';
  let status = doc.metadata.status ?? '';
  let approvedBy = doc.metadata.approvedBy;
  let approvedAt = doc.metadata.approvedAt;
  const invoices: PaymentRunInvoice[] = [];

  const runHeader = lines.find((l) => l.startsWith('payment_run_id,'));
  if (runHeader) {
    const values = runHeader.split(',');
    const parts = lines[lines.indexOf(runHeader) + 1]?.split(',') ?? [];
    void values;
    runId = parts[0] ?? runId;
    runDate = parts[1] ?? runDate;
    status = parts[2] ?? status;
    approvedBy = parts[3] ?? approvedBy;
    approvedAt = parts[4] ?? approvedAt;
  }

  const invoiceHeaderIndex = lines.findIndex((l) => l.startsWith('invoice_number,'));
  if (invoiceHeaderIndex >= 0) {
    const header = lines[invoiceHeaderIndex]!.split(',');
    for (let i = invoiceHeaderIndex + 1; i < lines.length; i++) {
      const line = lines[i]!;
      if (!/^[A-Za-z0-9-]+,/.test(line)) break;
      const values = line.split(',');
      const row: Record<string, string> = {};
      header.forEach((h, idx) => {
        row[h.trim()] = (values[idx] ?? '').trim();
      });
      if (!row.invoice_number) continue;
      invoices.push({
        invoiceNumber: row.invoice_number,
        supplierId: row.supplier_id ?? '',
        amountMinor: Number(row.amount_minor),
        currency: (row.currency ?? 'PKR') as Currency,
        dueDate: row.due_date ?? '',
      });
    }
  }
  if (!runDate && invoices.length === 0) return null;
  return { runId, runDate, status, approvedBy, approvedAt, invoices, sourceId: doc.sourceId };
}

export interface ForecastLine {
  date: string;
  label: string;
  amountMinor: number;
  currency: Currency;
  confidence: string;
  direction: 'in' | 'out';
}

/** Parse lines like "2027-03-08 | Card settlements (weekend) | PKR 95,000 | expected". */
export function parseCashForecast(doc: FixtureDocument): ForecastLine[] {
  const lines: ForecastLine[] = [];
  let direction: 'in' | 'out' = 'in';
  for (const raw of doc.body.split('\n')) {
    const line = raw.trim();
    if (/expected inflows/i.test(line)) {
      direction = 'in';
      continue;
    }
    if (/expected outflows/i.test(line)) {
      direction = 'out';
      continue;
    }
    const m = /^(\d{4}-\d{2}-\d{2})\s*\|\s*([^|]+?)\s*\|\s*(PKR|AED|USD)\s*([\d,]+(?:\.\d{1,2})?)\s*\|\s*([a-z]+)/i.exec(line);
    if (!m) continue;
    try {
      const parsed = parseMajorToMinorExact(m[4]!, m[3] as Currency);
      lines.push({
        date: m[1]!,
        label: m[2]!.trim(),
        amountMinor: parsed.amountMinor,
        currency: parsed.currency,
        confidence: m[5]!.toLowerCase(),
        direction,
      });
    } catch {
      // A malformed line is ignored rather than guessed.
    }
  }
  return lines;
}

export function expectedInflowsFromForecast(doc: FixtureDocument, fromLocalDate: string): ScheduledFlow[] {
  return parseCashForecast(doc)
    .filter((l) => l.direction === 'in' && l.date >= fromLocalDate)
    .map((l) => ({ date: l.date, amountMinor: l.amountMinor, sourceId: doc.sourceId, label: l.label }));
}

export function scheduledOutflowsFromForecast(
  doc: FixtureDocument,
  fromLocalDate: string,
  exclude: { invoiceNumber?: string },
): ScheduledFlow[] {
  return parseCashForecast(doc)
    .filter((l) => l.direction === 'out' && l.date >= fromLocalDate)
    .filter((l) => !/payroll/i.test(l.label))
    .filter((l) => (exclude.invoiceNumber ? !l.label.includes(exclude.invoiceNumber) : true))
    .map((l) => ({ date: l.date, amountMinor: l.amountMinor, sourceId: doc.sourceId, label: l.label }));
}

/** Numbered open questions from the close-questions document. */
export function parseCloseQuestions(doc: FixtureDocument): string[] {
  const questions: string[] = [];
  for (const raw of doc.body.split('\n')) {
    const m = /^\s*\d+\.\s+(.+)$/.exec(raw);
    if (m) questions.push(m[1]!.trim());
  }
  return questions;
}

export interface DemandInfo {
  payByDate: string;
  contactName: string;
  contactEmail: string;
  messageId: string | null;
  sourceId: string;
  threat: string | null;
}

export interface TaskContext {
  taskId: string;
  invoice: {
    invoiceId: string;
    invoiceNumber: string;
    amountMinor: number;
    currency: Currency;
    dueDate: string;
    supplierId: string;
    supplierName: string;
    sourceIds: string[];
    docSourceId: string;
  };
  supplier: { name: string; email: string };
  run: { runId: string; runDate: string; sourceId: string };
  demand: DemandInfo | null;
  demandMessageSourceId: string;
  demandText: string;
}
