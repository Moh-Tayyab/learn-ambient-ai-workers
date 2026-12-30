import { addDays, compareDates, isValidCalendarDate, isWorkingDay } from './calendar.ts';

export interface ScheduledFlow {
  date: string; // local date YYYY-MM-DD
  amountMinor: number; // positive number, direction given by the list it is in
  sourceId: string;
  label: string;
}

export interface ProjectionContext {
  nowIso: string;
  offsetMinutes: number;
  currency: string;
  /** Latest verified bank balance in minor units. */
  currentBalanceMinor: number;
  payrollDueMinor: number;
  payrollDate: string; // local date YYYY-MM-DD
  /** Confirmed outflows strictly in the future (e.g. payroll is passed separately). */
  scheduledOutflows: ScheduledFlow[];
  /** Expected inflows from a forecast document; counted only when flagged. */
  expectedInflows: ScheduledFlow[];
  candidate?: { payDate: string; amountMinor: number };
  balanceSourceId: string;
}

export interface ProjectionResult {
  balanceBeforePaymentMinor: number | null;
  balanceAfterMinor: number | null;
  balanceOnPaydayMinor: number;
  payrollCovered: boolean;
  expectedInflowsMinor: number;
  dependsOnForecast: boolean;
  sourceIds: string[];
  reasons: string[];
}

function sumFlows(flows: ScheduledFlow[], fromExclusive: string | null, toInclusive: string): number {
  return flows
    .filter((f) => (fromExclusive === null || compareDates(f.date, fromExclusive) > 0) && compareDates(f.date, toInclusive) <= 0)
    .reduce((sum, f) => sum + f.amountMinor, 0);
}

/**
 * The model proposes; this code checks. Every figure shown to the owner comes from here.
 *
 * Payroll rule (Nadia's rule): on payday, before payroll itself is paid, the projected
 * balance must be at least the payroll amount. No payment may leave the balance on payday
 * below payroll.
 */
export function computeProjection(ctx: ProjectionContext): ProjectionResult {
  if (!isValidCalendarDate(ctx.payrollDate)) throw new Error(`Invalid payroll date: ${ctx.payrollDate}`);
  if (ctx.candidate && !isValidCalendarDate(ctx.candidate.payDate)) {
    throw new Error(`Invalid candidate pay date: ${ctx.candidate.payDate}`);
  }
  if (!Number.isInteger(ctx.currentBalanceMinor) || !Number.isInteger(ctx.payrollDueMinor)) {
    throw new Error('Projection inputs must be integer minor units');
  }

  const reasons: string[] = [];
  const sourceIds = new Set<string>([ctx.balanceSourceId]);
  for (const f of [...ctx.scheduledOutflows, ...ctx.expectedInflows]) sourceIds.add(f.sourceId);

  const candidate = ctx.candidate;
  const candidateBeforePayday = candidate ? compareDates(candidate.payDate, ctx.payrollDate) <= 0 : false;

  // Projected balance on payday before payroll is paid (scheduled outflows exclude payroll).
  const inflowsOnOrBeforePayday = sumFlows(ctx.expectedInflows, null, ctx.payrollDate);
  let paydayBeforePayroll =
    ctx.currentBalanceMinor -
    sumFlows(ctx.scheduledOutflows, null, ctx.payrollDate) +
    inflowsOnOrBeforePayday;
  if (candidate && candidateBeforePayday) paydayBeforePayroll -= candidate.amountMinor;
  const forecastUsedOnPayday = inflowsOnOrBeforePayday > 0;
  const payrollCovered = paydayBeforePayroll >= ctx.payrollDueMinor;
  if (payrollCovered) {
    reasons.push(
      `Projected balance on payday (${ctx.payrollDate}) before payroll is ${paydayBeforePayroll}, at or above payroll ${ctx.payrollDueMinor}.`,
    );
  } else {
    reasons.push(
      `Projected balance on payday (${ctx.payrollDate}) before payroll would be ${paydayBeforePayroll}, below payroll ${ctx.payrollDueMinor}.`,
    );
  }

  if (!candidate) {
    return {
      balanceBeforePaymentMinor: null,
      balanceAfterMinor: null,
      balanceOnPaydayMinor: paydayBeforePayroll,
      payrollCovered,
      expectedInflowsMinor: 0,
      dependsOnForecast: forecastUsedOnPayday,
      sourceIds: [...sourceIds],
      reasons,
    };
  }

  const payDate = candidate.payDate;
  // Balance at the start of the candidate payment date, before the candidate payment.
  const inflowsBeforePayDate = sumFlows(ctx.expectedInflows, null, payDate);
  const outflowsBeforePayDate = sumFlows(ctx.scheduledOutflows, null, payDate);
  // Payroll is paid on payrollDate before anything later; include it for dates after payday.
  const payrollPaidByPayDate = compareDates(payDate, ctx.payrollDate) > 0 ? ctx.payrollDueMinor : 0;
  const balanceBeforePayment =
    ctx.currentBalanceMinor + inflowsBeforePayDate - outflowsBeforePayDate - payrollPaidByPayDate;
  const balanceAfter = balanceBeforePayment - candidate.amountMinor;
  const usesForecast = inflowsBeforePayDate > 0;

  if (usesForecast) {
    reasons.push(
      `This option depends on expected card settlements of ${inflowsBeforePayDate} from the cash forecast arriving on or before ${payDate}.`,
    );
  }
  if (compareDates(payDate, ctx.payrollDate) > 0) {
    reasons.push(`Payroll of ${ctx.payrollDueMinor} is paid on ${ctx.payrollDate} before this payment date.`);
  }

  return {
    balanceBeforePaymentMinor: balanceBeforePayment,
    balanceAfterMinor: balanceAfter,
    balanceOnPaydayMinor: paydayBeforePayroll,
    payrollCovered,
    expectedInflowsMinor: inflowsBeforePayDate,
    dependsOnForecast: usesForecast,
    sourceIds: [...sourceIds],
    reasons,
  };
}

/**
 * Find the first working day after payday where paying `amountMinor` keeps payroll covered
 * and leaves a non-negative balance, optionally relying on forecast inflows.
 */
export function earliestFeasibleDateAfterPayday(
  ctx: Omit<ProjectionContext, 'candidate'>,
  amountMinor: number,
  maxDays = 14,
): string | null {
  let date = addDays(ctx.payrollDate, 1);
  for (let i = 0; i < maxDays; i++) {
    if (isWorkingDay(date)) {
      const projection = computeProjection({ ...ctx, candidate: { payDate: date, amountMinor } });
      if (projection.payrollCovered && (projection.balanceAfterMinor ?? -1) >= 0) return date;
    }
    date = addDays(date, 1);
  }
  return null;
}
