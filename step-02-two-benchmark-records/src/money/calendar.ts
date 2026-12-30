/**
 * Date and time helpers for Ledger Desk.
 * Pakistan has no daylight saving (UTC+5); Dubai is UTC+4. We use fixed offsets so
 * arithmetic is deterministic and never depends on the host machine's timezone.
 */

export const PKT_OFFSET_MINUTES = 5 * 60;
export const DXB_OFFSET_MINUTES = 4 * 60;

export interface LocalParts {
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 = Sunday .. 6 = Saturday
  minutesOfDay: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function parseInstant(iso: string): number {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`Invalid ISO datetime: ${iso}`);
  return ms;
}

export function localParts(iso: string, offsetMinutes: number): LocalParts {
  const ms = parseInstant(iso);
  const shifted = new Date(ms + offsetMinutes * 60_000);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  return {
    date: `${year}-${pad2(month)}-${pad2(day)}`,
    time: `${pad2(hour)}:${pad2(minute)}`,
    year,
    month,
    day,
    hour,
    minute,
    weekday: shifted.getUTCDay(),
    minutesOfDay: hour * 60 + minute,
  };
}

export function formatInstant(localDate: string, hour: number, minute: number, offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const offset = `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
  return `${localDate}T${pad2(hour)}:${pad2(minute)}:00${offset}`;
}

/** Convert a local date + time in a fixed-offset zone to an instant that can be compared with Date.parse. */
export function localToEpochMs(localDate: string, hour: number, minute: number, offsetMinutes: number): number {
  const [y, m, d] = localDate.split('-').map(Number);
  if (!y || !m || !d || !isValidCalendarDate(localDate)) {
    throw new Error(`Invalid local date: ${localDate}`);
  }
  return Date.UTC(y, m - 1, d, hour, minute, 0, 0) - offsetMinutes * 60_000;
}

export function isValidCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function addDays(date: string, days: number): string {
  if (!isValidCalendarDate(date)) throw new Error(`Invalid date: ${date}`);
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + days));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function dayOfWeek(date: string): number {
  if (!isValidCalendarDate(date)) throw new Error(`Invalid date: ${date}`);
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
}

export function isWorkingDay(date: string): boolean {
  const dow = dayOfWeek(date);
  return dow >= 1 && dow <= 5;
}

/** Payroll is paid on the configured day, or the working day before when it falls on a weekend. */
export function payrollDateForMonth(year: number, month: number, payday: number): string {
  const candidate = `${year}-${pad2(month)}-${pad2(payday)}`;
  if (!isValidCalendarDate(candidate)) throw new Error(`Invalid payroll date ${candidate}`);
  let date = candidate;
  while (!isWorkingDay(date)) date = addDays(date, -1);
  return date;
}

export function compareDates(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** True when `nowIso` is strictly before the cutoff time on `localDate` in the given zone. */
export function isBeforeCutoff(
  nowIso: string,
  localDate: string,
  cutoffHour: number,
  cutoffMinute: number,
  offsetMinutes: number,
): boolean {
  return parseInstant(nowIso) < localToEpochMs(localDate, cutoffHour, cutoffMinute, offsetMinutes);
}

/** True when a same-day transfer can still be submitted at `nowIso` in the given zone. */
export function canSubmitSameDay(
  nowIso: string,
  cutoff: { hour: number; minute: number },
  offsetMinutes: number,
): boolean {
  const parts = localParts(nowIso, offsetMinutes);
  return parts.minutesOfDay < cutoff.hour * 60 + cutoff.minute;
}

/** True when `nowIso` falls inside the organisation's quiet hours (may wrap midnight). */
export function isQuietTime(
  nowIso: string,
  quiet: { startHour: number; endHour: number },
  offsetMinutes: number,
): boolean {
  const { hour } = localParts(nowIso, offsetMinutes);
  if (quiet.startHour === quiet.endHour) return false;
  if (quiet.startHour > quiet.endHour) return hour >= quiet.startHour || hour < quiet.endHour;
  return hour >= quiet.startHour && hour < quiet.endHour;
}

/** Inclusive date range helper. */
export function isDateWithin(date: string, from: string, to: string): boolean {
  return date >= from && date <= to;
}
