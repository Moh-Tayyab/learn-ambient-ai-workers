import type { SpendEntry, SpendLimits, WorkerIdentity } from '../contracts/identity.ts';

export const DEFAULT_SPEND_LIMITS: SpendLimits = {
  perTaskMicros: 500_000,
  perDutyPerDayMicros: 5_000_000,
  perOrgPerMonthMicros: 50_000_000,
};
import type { RecordStore } from '../records/store.ts';
import { localParts } from '../money/calendar.ts';

export async function loadWorkerIdentity(store: RecordStore, orgId: string): Promise<WorkerIdentity | null> {
  return store.get<WorkerIdentity>('worker_identities', orgId, orgId);
}

export interface SpendCheckInput {
  orgId: string;
  dutyId: string;
  taskId?: string;
  nowIso: string;
  estimatedCostMicros: number;
  /** Local offset used to decide what "a day" and "a month" mean for the customer. */
  offsetMinutes?: number;
}

export interface SpendCheckResult {
  allowed: boolean;
  reason?: string;
  perTaskMicros: number;
  perDutyPerDayMicros: number;
  perOrgPerMonthMicros: number;
}

/**
 * Checks the three limits BEFORE a call is made. A run that would pass a limit stops;
 * it never just logs a warning after the money is spent.
 */
export async function checkSpendingLimits(store: RecordStore, input: SpendCheckInput): Promise<SpendCheckResult> {
  const identity = await loadWorkerIdentity(store, input.orgId);
  if (!identity) {
    return { allowed: false, reason: 'No worker identity or spending limits are provisioned for this company.', perTaskMicros: 0, perDutyPerDayMicros: 0, perOrgPerMonthMicros: 0 };
  }
  const limits = identity.spendLimits;
  const entries = await store.list<SpendEntry>('spend_entries', input.orgId);
  const local = localParts(input.nowIso, input.offsetMinutes ?? 300);
  const dayKey = local.date;
  const monthKey = local.date.slice(0, 7);

  let taskSpent = 0;
  let dutyDaySpent = 0;
  let orgMonthSpent = 0;
  for (const e of entries) {
    const at = localParts(e.at, input.offsetMinutes ?? 300);
    if (input.taskId && e.taskId === input.taskId) taskSpent += e.costMicros;
    if (e.dutyId === input.dutyId && at.date === dayKey) dutyDaySpent += e.costMicros;
    if (at.date.slice(0, 7) === monthKey) orgMonthSpent += e.costMicros;
  }
  const estimate = input.estimatedCostMicros;

  if (input.taskId && taskSpent + estimate > limits.perTaskMicros) {
    return {
      allowed: false,
      reason: `Task limit would be passed: spent ${taskSpent} + estimate ${estimate} > per-task limit ${limits.perTaskMicros} micros USD.`,
      ...limits,
    };
  }
  if (dutyDaySpent + estimate > limits.perDutyPerDayMicros) {
    return {
      allowed: false,
      reason: `Duty daily limit would be passed: spent ${dutyDaySpent} + estimate ${estimate} > per-duty-per-day limit ${limits.perDutyPerDayMicros} micros USD.`,
      ...limits,
    };
  }
  if (orgMonthSpent + estimate > limits.perOrgPerMonthMicros) {
    return {
      allowed: false,
      reason: `Company monthly limit would be passed: spent ${orgMonthSpent} + estimate ${estimate} > per-company-per-month limit ${limits.perOrgPerMonthMicros} micros USD.`,
      ...limits,
    };
  }
  return { allowed: true, ...limits };
}

export async function recordSpend(store: RecordStore, orgId: string, entry: SpendEntry): Promise<void> {
  await store.put('spend_entries', orgId, entry.id, entry);
}

export async function spentForTask(store: RecordStore, orgId: string, taskId: string): Promise<number> {
  const entries = await store.list<SpendEntry>('spend_entries', orgId);
  return entries.filter((e) => e.taskId === taskId).reduce((sum, e) => sum + e.costMicros, 0);
}

export async function spentForDutyOnDay(
  store: RecordStore,
  orgId: string,
  dutyId: string,
  localDate: string,
  offsetMinutes = 300,
): Promise<number> {
  const entries = await store.list<SpendEntry>('spend_entries', orgId);
  return entries
    .filter((e) => e.dutyId === dutyId && localParts(e.at, offsetMinutes).date === localDate)
    .reduce((sum, e) => sum + e.costMicros, 0);
}
