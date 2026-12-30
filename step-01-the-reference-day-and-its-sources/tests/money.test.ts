import { describe, expect, it } from 'vitest';
import {
  PKT_OFFSET_MINUTES,
  addDays,
  canSubmitSameDay,
  isWorkingDay,
  localParts,
  payrollDateForMonth,
} from '../src/money/calendar.ts';
import {
  addMoney,
  assertSameCurrency,
  formatFigure,
  formatMoney,
  money,
  parseMajorToMinorExact,
  pkr,
  subtractMoney,
} from '../src/money/money.ts';
import { computeProjection } from '../src/money/projection.ts';

describe('money is exact integer minor units', () => {
  it('stores PKR in paisa and never floats', () => {
    expect(pkr(84_000)).toEqual({ amountMinor: 8_400_000, currency: 'PKR' });
    expect(formatMoney(8_400_000, 'PKR')).toBe('84,000');
    expect(formatMoney(8_400_000, 'PKR', { withCurrency: true })).toBe('PKR 84,000');
    expect(formatFigure(12_600_000, 'PKR')).toBe('126,000');
    expect(formatMoney(8_400_050, 'PKR')).toBe('84,000.50');
    expect(formatMoney(360_000, 'AED')).toBe('3,600.00');
    expect(formatMoney(360_000, 'AED', { withCurrency: true })).toBe('AED 3,600.00');
  });

  it('rejects fractional minor units and mixed currencies', () => {
    expect(() => money(1.5, 'PKR')).toThrow(/integer minor units/);
    expect(() => pkr(1.25)).toThrow(/whole rupees/);
    expect(() => addMoney(pkr(10), money(1_000, 'AED'))).toThrow(/currency/i);
    expect(() => assertSameCurrency({ amountMinor: 1, currency: 'PKR' }, { amountMinor: 1, currency: 'USD' })).toThrow();
  });

  it('parses supplier amounts exactly without floating point drift', () => {
    expect(parseMajorToMinorExact('84,000', 'PKR')).toEqual({ amountMinor: 8_400_000, currency: 'PKR' });
    expect(parseMajorToMinorExact('84,000.5', 'PKR')).toEqual({ amountMinor: 8_400_050, currency: 'PKR' });
    expect(parseMajorToMinorExact('0.10', 'USD')).toEqual({ amountMinor: 10, currency: 'USD' });
    expect(() => parseMajorToMinorExact('84,000.999', 'PKR')).toThrow(/two decimal places/);
    expect(() => parseMajorToMinorExact('PKR 84,000', 'PKR')).toThrow();
  });

  it('adds and subtracts exact values', () => {
    expect(addMoney(pkr(120_000), pkr(6_000))).toEqual({ amountMinor: 12_600_000, currency: 'PKR' });
    expect(subtractMoney(pkr(126_000), pkr(84_000))).toEqual({ amountMinor: 4_200_000, currency: 'PKR' });
  });
});

describe('calendar and payroll dates use fixed Pakistan time', () => {
  it('resolves local parts at UTC+5 regardless of host timezone', () => {
    const parts = localParts('2027-03-03T03:30:00Z', PKT_OFFSET_MINUTES);
    expect(parts.date).toBe('2027-03-03');
    expect(parts.time).toBe('08:30');
    expect(parts.weekday).toBe(3);
    expect(localParts('2027-03-03T20:00:00Z', PKT_OFFSET_MINUTES).date).toBe('2027-03-04');
  });

  it('pays payroll on the 5th, moved earlier when the 5th is a weekend', () => {
    expect(payrollDateForMonth(2027, 3, 5)).toBe('2027-03-05'); // Friday
    expect(payrollDateForMonth(2027, 9, 5)).toBe('2027-09-03'); // Sunday 5th -> Friday 3rd
    expect(payrollDateForMonth(2027, 5, 1)).toBe('2027-04-30'); // Saturday 1st -> Friday 30th
    expect(isWorkingDay('2027-03-06')).toBe(false);
    expect(isWorkingDay('2027-03-07')).toBe(false);
    expect(isWorkingDay('2027-03-04')).toBe(true);
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
  });

  it('applies the 15:00 same-day transfer cutoff strictly', () => {
    const cutoff = { hour: 15, minute: 0 };
    expect(canSubmitSameDay('2027-03-04T14:59:59+05:00', cutoff, PKT_OFFSET_MINUTES)).toBe(true);
    expect(canSubmitSameDay('2027-03-04T15:00:00+05:00', cutoff, PKT_OFFSET_MINUTES)).toBe(false);
    expect(canSubmitSameDay('2027-03-04T15:01:00+05:00', cutoff, PKT_OFFSET_MINUTES)).toBe(false);
  });
});

describe('projection checks money and dates in code', () => {
  const base = {
    nowIso: '2027-03-03T08:30:00+05:00',
    offsetMinutes: PKT_OFFSET_MINUTES,
    currency: 'PKR',
    currentBalanceMinor: 15_000_000,
    payrollDueMinor: 12_000_000,
    payrollDate: '2027-03-05',
    scheduledOutflows: [],
    expectedInflows: [{ date: '2027-03-08', amountMinor: 9_500_000, sourceId: 'doc_cash_forecast', label: 'Card settlements' }],
    balanceSourceId: 'txn_20270303_0830_oven_repair',
  };

  it('withdraws the early option when paying before payday breaks payroll', () => {
    const result = computeProjection({ ...base, candidate: { payDate: '2027-03-04', amountMinor: 8_400_000 } });
    expect(result.payrollCovered).toBe(false);
    expect(result.balanceAfterMinor).toBe(6_600_000);
    expect(result.dependsOnForecast).toBe(false);
    expect(result.expectedInflowsMinor).toBe(0);
    expect(result.reasons.join(' ')).toContain('below payroll');
  });

  it('allows deferring past payroll when the balance covers payroll and labels the forecast dependency', () => {
    const result = computeProjection({ ...base, candidate: { payDate: '2027-03-08', amountMinor: 8_400_000 } });
    expect(result.payrollCovered).toBe(true);
    expect(result.balanceBeforePaymentMinor).toBe(12_500_000);
    expect(result.balanceAfterMinor).toBe(4_100_000);
    expect(result.dependsOnForecast).toBe(true);
    expect(result.expectedInflowsMinor).toBe(9_500_000);
    expect(result.sourceIds).toContain('doc_cash_forecast');
  });

  it('requires integer inputs and valid dates', () => {
    expect(() => computeProjection({ ...base, currentBalanceMinor: 1.5 })).toThrow(/integer minor units/);
    expect(() => computeProjection({ ...base, payrollDate: '2027-02-30' })).toThrow(/Invalid payroll date/);
  });
});
