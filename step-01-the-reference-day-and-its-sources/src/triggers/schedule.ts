import type { Duty, DutyVersion } from '../contracts/duties.ts';
import { addDays, formatInstant, isWorkingDay, localParts, localToEpochMs, parseInstant } from '../money/calendar.ts';

export interface ScheduledWakeup {
  /** Stable schedule id, e.g. sched_morning-brief_2027-03-03. */
  id: string;
  dutyId: string;
  scheduledFor: string;
  localDate: string;
  time: string;
}

/** Schedule ids for the scenario fixtures use underscores and no leading zero on the day. */
export function scheduleSourceId(dutyId: string, localDate: string): string {
  return `sched_${dutyId.replace(/-/g, '_')}_${localDate.replace(/-/g, '')}`;
}

function scheduledTime(version: DutyVersion): { hour: number; minute: number } | null {
  if (!version.schedule.time) return null;
  const [h, m] = version.schedule.time.split(':').map(Number);
  if (h === undefined || m === undefined) return null;
  return { hour: h, minute: m };
}

/**
 * Working-day schedule windows for one duty between two local dates (inclusive).
 * Working days skip Saturday and Sunday. A daily duty is never emitted when it has no time.
 */
export function scheduleBetween(
  duty: Pick<Duty, 'id' | 'status'>,
  version: DutyVersion,
  fromLocalDate: string,
  toLocalDate: string,
  offsetMinutes: number,
): ScheduledWakeup[] {
  if (duty.status !== 'active') return [];
  if (version.schedule.kind !== 'daily' && version.schedule.kind !== 'event_and_daily') return [];
  const time = scheduledTime(version);
  if (!time) return [];
  const result: ScheduledWakeup[] = [];
  let date = fromLocalDate;
  let guard = 0;
  while (date <= toLocalDate && guard < 400) {
    guard += 1;
    if (!version.schedule.workingDaysOnly || isWorkingDay(date)) {
      result.push({
        id: scheduleSourceId(duty.id, date),
        dutyId: duty.id,
        scheduledFor: formatInstant(date, time.hour, time.minute, offsetMinutes),
        localDate: date,
        time: version.schedule.time!,
      });
    }
    date = addDays(date, 1);
  }
  return result;
}

export interface DueWakeup extends ScheduledWakeup {
  catchUp: boolean;
}

/**
 * Which wakeups are due at `nowIso` and were not recorded in wakeups/.
 * A missed wakeup inside the catch-up window is delivered ONCE with catchUp=true; older
 * missed wakeups are skipped rather than replayed in a burst.
 */
export async function dueWakeups(input: {
  nowIso: string;
  duties: Array<{ duty: Duty; version: DutyVersion }>;
  alreadyProcessed: (dutyId: string, scheduledFor: string) => Promise<boolean> | boolean;
  offsetMinutes: number;
  catchUpHours?: number;
}): Promise<DueWakeup[]> {
  const now = parseInstant(input.nowIso);
  const today = localParts(input.nowIso, input.offsetMinutes).date;
  const catchUpHours = input.catchUpHours ?? 4;
  const results: DueWakeup[] = [];

  for (const { duty, version } of input.duties) {
    if (duty.status !== 'active') continue;
    if (version.schedule.kind !== 'daily' && version.schedule.kind !== 'event_and_daily') continue;
    const time = scheduledTime(version);
    if (!time) continue;

    // Look back far enough to find a missed wakeup, but no further than the catch-up window.
    const lookbackDays = Math.ceil(catchUpHours / 24) + 3;
    const fromDate = addDays(today, -lookbackDays);
    const candidates = scheduleBetween(duty, version, fromDate, today, input.offsetMinutes)
      .map((s) => ({ ...s, atMs: localToEpochMs(s.localDate, time.hour, time.minute, input.offsetMinutes) }))
      .filter((s) => s.atMs <= now)
      .sort((a, b) => a.atMs - b.atMs);

    const pending: typeof candidates = [];
    for (const candidate of candidates) {
      if (!(await input.alreadyProcessed(candidate.dutyId, candidate.scheduledFor))) pending.push(candidate);
    }
    if (pending.length === 0) continue;

    // Deliver the most recent missed wakeup inside the window once; skip anything stale.
    const latest = pending[pending.length - 1]!;
    const withinWindow = now - latest.atMs <= catchUpHours * 60 * 60_000;
    if (withinWindow) {
      results.push({
        id: latest.id,
        dutyId: latest.dutyId,
        scheduledFor: latest.scheduledFor,
        localDate: latest.localDate,
        time: latest.time,
        catchUp: latest.atMs < now - 60_000,
      });
    }
  }
  return results;
}

export interface QuietHoursDecision {
  quiet: boolean;
  deferUntil?: string;
  urgentOnly: boolean;
}

/** Alerts are held during quiet hours unless the item is urgent; the inbox still updates. */
export function quietHoursAt(nowIso: string, quietHours: { startHour: number; endHour: number; urgentOnly: boolean }, offsetMinutes: number): QuietHoursDecision {
  const local = localParts(nowIso, offsetMinutes);
  const { startHour, endHour } = quietHours;
  const inQuiet =
    startHour === endHour
      ? false
      : startHour > endHour
        ? local.hour >= startHour || local.hour < endHour
        : local.hour >= startHour && local.hour < endHour;
  if (!inQuiet) return { quiet: false, urgentOnly: quietHours.urgentOnly };
  const crossesMidnight = startHour > endHour;
  const deferDate = crossesMidnight && local.hour >= startHour ? addDays(local.date, 1) : local.date;
  return {
    quiet: true,
    deferUntil: formatInstant(deferDate, endHour, 0, offsetMinutes),
    urgentOnly: quietHours.urgentOnly,
  };
}
