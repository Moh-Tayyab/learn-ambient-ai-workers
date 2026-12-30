import type { Currency } from '../contracts/common.ts';
import type { MemoryRule } from '../contracts/identity.ts';
import type { Option, RejectedOption } from '../contracts/tasks.ts';
import { canSubmitSameDay, compareDates, dayOfWeek, localParts } from './calendar.ts';
import { formatFigure, formatMoney, money } from './money.ts';
import {
  computeProjection,
  earliestFeasibleDateAfterPayday,
  type ProjectionContext,
  type ScheduledFlow,
} from './projection.ts';

export interface InvoiceFacts {
  invoiceId: string;
  invoiceNumber: string;
  amountMinor: number;
  currency: Currency;
  dueDate: string;
  runDate: string;
  inApprovedRun: boolean;
  supplierId: string;
  supplierName: string;
  sourceIds: string[];
}

export interface SupplierContact {
  name: string;
  email: string;
}

export interface InvoiceDemand {
  /** Local date the supplier demands payment by (YYYY-MM-DD). */
  payByDate: string;
  sourceId: string;
}

export interface BillsMoneyInput {
  nowIso: string;
  offsetMinutes: number;
  currency: Currency;
  currentBalanceMinor: number;
  balanceSourceId: string;
  payrollDueMinor: number;
  payrollDate: string;
  /** Confirmed future outflows besides payroll and the candidate invoice. */
  scheduledOutflows: ScheduledFlow[];
  /** Expected inflows from the cash forecast document. */
  expectedInflows: ScheduledFlow[];
  invoice: InvoiceFacts;
  supplier: SupplierContact;
  demand: InvoiceDemand | null;
  transferCutoff: { hour: number; minute: number };
  memoryRules?: MemoryRule[];
  taskId?: string;
  /** Current time used for computedAt; defaults to nowIso. */
  computedAt?: string;
}

export interface ComputedOptions {
  options: Option[];
  rejected: RejectedOption[];
  flags: string[];
  figures: Record<string, number>;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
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

export function formatDateLabel(date: string, includeYear = false): string {
  const [y, m, d] = date.split('-').map(Number);
  const weekday = WEEKDAYS[dayOfWeek(date)];
  const month = MONTHS[(m ?? 1) - 1];
  return `${weekday} ${d} ${month}${includeYear ? ` ${y}` : ''}`;
}

function baseContext(input: BillsMoneyInput): Omit<ProjectionContext, 'candidate'> {
  return {
    nowIso: input.nowIso,
    offsetMinutes: input.offsetMinutes,
    currency: input.currency,
    currentBalanceMinor: input.currentBalanceMinor,
    payrollDueMinor: input.payrollDueMinor,
    payrollDate: input.payrollDate,
    scheduledOutflows: input.scheduledOutflows,
    expectedInflows: input.expectedInflows,
    balanceSourceId: input.balanceSourceId,
  };
}

function activeRules(rules: MemoryRule[] | undefined, nowIso: string): MemoryRule[] {
  if (!rules) return [];
  return rules.filter((r) => r.active && !r.deletedAt && (!r.expiresAt || Date.parse(r.expiresAt) > Date.parse(nowIso)));
}

function memoryRuleViolation(input: BillsMoneyInput, payDate: string): string | null {
  for (const rule of activeRules(input.memoryRules, input.nowIso)) {
    const scopeMatches =
      rule.scope.type === 'org' ||
      (rule.scope.type === 'supplier' && rule.scope.target === input.invoice.supplierId) ||
      (rule.scope.type === 'invoice' && rule.scope.target === input.invoice.invoiceNumber) ||
      (rule.scope.type === 'duty' && rule.scope.target === 'watch-bills');
    if (!scopeMatches) continue;
    const neverLate = /\bnever\b.*\bpay\b.*\blate\b/i.test(rule.text);
    const neverEarly = /\bnever\b.*\bpay\b.*\bearly\b/i.test(rule.text);
    if (neverLate && compareDates(payDate, input.invoice.dueDate) > 0) {
      return `Conflicts with Nadia's confirmed rule: "${rule.text}" (paying after the due date ${input.invoice.dueDate}).`;
    }
    if (neverEarly && compareDates(payDate, input.invoice.dueDate) < 0) {
      return `Conflicts with Nadia's confirmed rule: "${rule.text}" (paying before the due date ${input.invoice.dueDate}).`;
    }
  }
  return null;
}

function optionId(kind: Option['kind'], date: string): string {
  const shortKind = kind === 'pay_invoice' ? 'pay' : kind === 'request_terms' ? 'keep' : kind === 'request_defer' ? 'defer' : kind;
  return `${shortKind}:${date}`;
}

interface CandidateResult {
  option: Option | null;
  rejected: RejectedOption | null;
}

function buildPayCandidate(
  input: BillsMoneyInput,
  payDate: string,
  label: string,
  demandSourceIds: string[],
): CandidateResult {
  const ctx = baseContext(input);
  const projection = computeProjection({
    ...ctx,
    candidate: { payDate, amountMinor: input.invoice.amountMinor },
  });
  const ruleViolation = memoryRuleViolation(input, payDate);
  const sameDayCutoffFailed =
    payDate === localParts(input.nowIso, input.offsetMinutes).date &&
    !canSubmitSameDay(input.nowIso, input.transferCutoff, input.offsetMinutes);

  const reasons = [...projection.reasons];
  if (sameDayCutoffFailed) {
    reasons.push(
      `The ${String(input.transferCutoff.hour).padStart(2, '0')}:${String(input.transferCutoff.minute).padStart(2, '0')} same-day transfer cut-off has passed.`,
    );
  }
  if (ruleViolation) reasons.push(ruleViolation);

  const verified = projection.payrollCovered && !sameDayCutoffFailed && !ruleViolation;
  const figures = {
    currency: input.currency,
    balanceBeforeMinor: input.currentBalanceMinor,
    balanceBeforePaymentMinor: projection.balanceBeforePaymentMinor,
    balanceAfterMinor: projection.balanceAfterMinor,
    balanceOnPaydayMinor: projection.balanceOnPaydayMinor,
    payrollDueMinor: input.payrollDueMinor,
    payrollCovered: projection.payrollCovered,
    expectedInflowsMinor: projection.expectedInflowsMinor,
    dependsOnForecast: projection.dependsOnForecast,
    computedAt: input.computedAt ?? input.nowIso,
  };
  const id = optionId('pay_invoice', payDate);
  const amount = formatFigure(input.invoice.amountMinor, input.currency);
  const after = formatFigure(projection.balanceAfterMinor ?? 0, input.currency);
  const payday = formatFigure(projection.balanceOnPaydayMinor, input.currency);
  const payroll = formatFigure(input.payrollDueMinor, input.currency);

  if (!verified) {
    return {
      option: null,
      rejected: {
        optionId: id,
        label,
        reason: reasons.join(' '),
        figures,
      },
    };
  }

  const option: Option = {
    id,
    kind: 'pay_invoice',
    label,
    summary: `Pay ${input.invoice.invoiceNumber} (${amount}) on ${formatDateLabel(payDate, true)}. Balance after payment ${after}; balance on payday before payroll ${payday}, so payroll (${payroll}) stays covered.`,
    parameters: {
      invoiceId: input.invoice.invoiceId,
      invoiceNumber: input.invoice.invoiceNumber,
      amountMinor: input.invoice.amountMinor,
      payDate,
      recipient: input.supplier,
    },
    figures,
    verified: true,
    reasons,
    sourceIds: [...new Set([...input.invoice.sourceIds, input.balanceSourceId, ...projection.sourceIds, ...demandSourceIds])],
  };
  return { option, rejected: null };
}

function buildReplyCandidate(
  input: BillsMoneyInput,
  kind: 'request_terms' | 'request_defer',
  proposedPayDate: string,
  label: string,
  demandSourceIds: string[],
): CandidateResult {
  const ctx = baseContext(input);
  // Asking to keep terms still means paying on the run date, so code checks that date.
  // Asking to defer means paying on the proposed later date.
  const projection = computeProjection({
    ...ctx,
    candidate: { payDate: proposedPayDate, amountMinor: input.invoice.amountMinor },
  });
  const ruleViolation = memoryRuleViolation(input, proposedPayDate);
  const reasons = [...projection.reasons];
  if (ruleViolation) reasons.push(ruleViolation);
  const verified = projection.payrollCovered && (projection.balanceAfterMinor ?? -1) >= 0 && !ruleViolation;

  const figures = {
    currency: input.currency,
    balanceBeforeMinor: input.currentBalanceMinor,
    balanceBeforePaymentMinor: projection.balanceBeforePaymentMinor,
    balanceAfterMinor: projection.balanceAfterMinor,
    balanceOnPaydayMinor: projection.balanceOnPaydayMinor,
    payrollDueMinor: input.payrollDueMinor,
    payrollCovered: projection.payrollCovered,
    expectedInflowsMinor: projection.expectedInflowsMinor,
    dependsOnForecast: projection.dependsOnForecast,
    computedAt: input.computedAt ?? input.nowIso,
  };
  const id = optionId(kind, proposedPayDate);
  if (!verified) {
    return { option: null, rejected: { optionId: id, label, reason: reasons.join(' '), figures } };
  }

  const amount = formatFigure(input.invoice.amountMinor, input.currency);
  const before = formatFigure(projection.balanceBeforePaymentMinor ?? 0, input.currency);
  const after = formatFigure(projection.balanceAfterMinor ?? 0, input.currency);

  let summary: string;
  if (kind === 'request_terms') {
    summary = `Ask ${input.supplier.name} to keep the agreed terms: pay ${input.invoice.invoiceNumber} on ${formatDateLabel(proposedPayDate, true)} as in the approved payment run. A draft is ready.`;
  } else {
    const forecastNote = projection.dependsOnForecast
      ? ` This depends on expected card settlements of ${formatFigure(projection.expectedInflowsMinor, input.currency)} from the cash forecast.`
      : '';
    summary = `Ask ${input.supplier.name} to accept payment of ${input.invoice.invoiceNumber} (${amount}) on ${formatDateLabel(proposedPayDate, true)}. After payday and before this payment the projected balance is ${before}; after paying it is ${after}.${forecastNote} A draft is ready.`;
  }

  const option: Option = {
    id,
    kind,
    label,
    summary,
    parameters: {
      invoiceId: input.invoice.invoiceId,
      invoiceNumber: input.invoice.invoiceNumber,
      amountMinor: input.invoice.amountMinor,
      payDate: proposedPayDate,
      recipient: input.supplier,
    },
    figures,
    verified: true,
    reasons,
    sourceIds: [...new Set([...input.invoice.sourceIds, input.balanceSourceId, ...projection.sourceIds, ...demandSourceIds])],
  };
  return { option, rejected: null };
}

/**
 * Compute and verify the options for an invoice whose supplier has (or has not) demanded new terms.
 * Nothing in the returned options trusts a model-generated figure.
 */
export function computeInvoiceOptions(input: BillsMoneyInput): ComputedOptions {
  if (!Number.isInteger(input.invoice.amountMinor) || input.invoice.amountMinor <= 0) {
    throw new Error('Invoice amount must be a positive integer in minor units');
  }
  if (input.invoice.currency !== input.currency) {
    throw new Error(
      `Invoice currency ${input.invoice.currency} differs from the account currency ${input.currency}; convert with a dated FX source before proposing a payment.`,
    );
  }

  const options: Option[] = [];
  const rejected: RejectedOption[] = [];
  const flags: string[] = [];
  const figures: Record<string, number> = {};

  const demandSourceIds = input.demand ? [input.demand.sourceId] : [];
  const runDate = input.invoice.runDate;

  if (!input.demand) {
    // Routine invoice: no changed terms. Compute whether the approved run still covers payroll.
    const result = buildPayCandidate(input, runDate, `Pay ${input.invoice.invoiceNumber} as approved on ${formatDateLabel(runDate)}`, []);
    if (result.option) options.push(result.option);
    if (result.rejected) rejected.push(result.rejected);
    return { options, rejected, flags, figures };
  }

  const paysEarlier = compareDates(input.demand.payByDate, runDate) < 0;
  if (!paysEarlier) {
    // The supplier's demand is not a change from the agreed terms; nothing material to escalate.
    const result = buildPayCandidate(input, runDate, `Pay ${input.invoice.invoiceNumber} as approved on ${formatDateLabel(runDate)}`, demandSourceIds);
    if (result.option) options.push(result.option);
    if (result.rejected) rejected.push(result.rejected);
    return { options, rejected, flags, figures };
  }

  // Option 1: pay on the supplier's demanded date, checked by code.
  const earlyLabel = `Pay ${input.invoice.invoiceNumber} on ${formatDateLabel(input.demand.payByDate)} before the ${String(input.transferCutoff.hour).padStart(2, '0')}:${String(input.transferCutoff.minute).padStart(2, '0')} cut-off`;
  const early = buildPayCandidate(input, input.demand.payByDate, earlyLabel, demandSourceIds);
  if (early.option) {
    options.push(early.option);
    figures.pay_early_balance_after = early.option.figures.balanceAfterMinor ?? 0;
  }
  if (early.rejected) {
    rejected.push(early.rejected);
    figures.pay_early_balance_on_payday = early.rejected.figures?.balanceOnPaydayMinor ?? 0;
  }

  // Option 2: ask the supplier to keep the approved run's terms (pay on run date).
  const keepLabel = `Ask ${input.invoice.supplierName} to keep the agreed ${formatDateLabel(runDate)} terms`;
  const keep = buildReplyCandidate(input, 'request_terms', runDate, keepLabel, demandSourceIds);
  if (keep.option) {
    options.push(keep.option);
    figures.keep_terms_balance_after = keep.option.figures.balanceAfterMinor ?? 0;
  }
  if (keep.rejected) {
    rejected.push(keep.rejected);
    figures.keep_terms_balance_on_payday = keep.rejected.figures?.balanceOnPaydayMinor ?? 0;
  }

  // Option 3: only when neither earlier route keeps payroll covered, find a later feasible date.
  if (options.length === 0) {
    const ctx = baseContext(input);
    const laterDate = earliestFeasibleDateAfterPayday(ctx, input.invoice.amountMinor);
    if (laterDate) {
      const deferLabel = `Ask ${input.invoice.supplierName} to accept payment on ${formatDateLabel(laterDate)}`;
      const defer = buildReplyCandidate(input, 'request_defer', laterDate, deferLabel, demandSourceIds);
      if (defer.option) {
        options.push(defer.option);
        figures.defer_balance_before_payment = defer.option.figures.balanceBeforePaymentMinor ?? 0;
        figures.defer_balance_after = defer.option.figures.balanceAfterMinor ?? 0;
      }
      if (defer.rejected) rejected.push(defer.rejected);
    } else {
      flags.push('no_feasible_payment_date');
    }
  }

  return { options, rejected, flags, figures };
}

/** Verify a single proposed payment date without trusting any model-supplied figures. */
export function verifyPayDate(
  input: BillsMoneyInput,
  payDate: string,
): { verified: boolean; reason: string; projection: ReturnType<typeof computeProjection> } {
  const projection = computeProjection({
    ...baseContext(input),
    candidate: { payDate, amountMinor: input.invoice.amountMinor },
  });
  const ruleViolation = memoryRuleViolation(input, payDate);
  let reason = projection.reasons.join(' ');
  if (ruleViolation) reason = `${reason} ${ruleViolation}`;
  return { verified: projection.payrollCovered && !ruleViolation, reason, projection };
}

export function describeMoney(amountMinor: number, currency: Currency): string {
  return formatMoney(amountMinor, currency, { withCurrency: true });
}

export function makeExactMoney(amountMinor: number, currency: Currency) {
  return money(amountMinor, currency);
}
