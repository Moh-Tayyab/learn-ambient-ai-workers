import type { Currency, Money } from '../contracts/common.ts';

const SYMBOLS: Record<Currency, string> = { PKR: 'PKR', AED: 'AED', USD: 'USD' };
const MINOR_PER_UNIT = 100;

export function money(amountMinor: number, currency: Currency): Money {
  if (!Number.isInteger(amountMinor)) {
    throw new Error(`Money amount must be integer minor units, received ${String(amountMinor)}`);
  }
  return { amountMinor, currency };
}

/** Convenience constructor: pkr(84_000) => 8_400_000 paisa. */
export function pkr(rupees: number): Money {
  if (!Number.isInteger(rupees)) throw new Error('pkr() takes whole rupees only');
  return money(rupees * MINOR_PER_UNIT, 'PKR');
}

export function aed(dirhams: number, fils = 0): Money {
  if (!Number.isInteger(dirhams) || !Number.isInteger(fils)) throw new Error('aed() takes whole numbers only');
  return money(dirhams * MINOR_PER_UNIT + fils, 'AED');
}

export function addMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amountMinor + b.amountMinor, a.currency);
}

export function subtractMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amountMinor - b.amountMinor, a.currency);
}

export function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new Error(`Currency mismatch: ${a.currency} vs ${b.currency}`);
  }
}

/** Parse a decimal amount from text without floating point (e.g. "84,000.00"). */
export function parseMajorToMinorExact(input: string, currency: Currency): Money {
  const normalized = input.trim().replace(/,/g, '');
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) {
    throw new Error(`Invalid money amount "${input}" for ${currency}: at most two decimal places are allowed`);
  }
  const sign = match[1] === '-' ? -1 : 1;
  const units = Number(match[2]);
  const fraction = (match[3] ?? '').padEnd(2, '0');
  const minor = sign * (units * MINOR_PER_UNIT + Number(fraction));
  if (!Number.isSafeInteger(minor)) throw new Error(`Amount out of range: ${input}`);
  return money(minor, currency);
}

/**
 * Format integer minor units for display. Whole PKR amounts have no decimals,
 * matching Nadia's reference day ("126,000"); other values keep two decimals.
 */
export function formatMoney(
  amountMinor: number,
  currency: Currency,
  options: { withCurrency?: boolean; alwaysDecimals?: boolean } = {},
): string {
  if (!Number.isInteger(amountMinor)) throw new Error('formatMoney expects integer minor units');
  const negative = amountMinor < 0;
  const abs = Math.abs(amountMinor);
  const units = Math.floor(abs / MINOR_PER_UNIT);
  const cents = abs % MINOR_PER_UNIT;
  const includeDecimals = options.alwaysDecimals || currency !== 'PKR' || cents !== 0;
  const unitText = units.toLocaleString('en-US');
  const numberText = includeDecimals ? `${unitText}.${String(cents).padStart(2, '0')}` : unitText;
  const signed = negative ? `-${numberText}` : numberText;
  return options.withCurrency ? `${SYMBOLS[currency]} ${signed}` : signed;
}

/** Format from minor units when a compact "126,000" figure is expected. */
export function formatFigure(amountMinor: number, currency: Currency): string {
  return formatMoney(amountMinor, currency, { withCurrency: false });
}
