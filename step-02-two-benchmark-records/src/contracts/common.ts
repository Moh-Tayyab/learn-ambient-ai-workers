import { z } from 'zod';

/** Tenant identifiers are always derived from verified identity, never from request input. */
export const OrgIdSchema = z.string().regex(/^org_[a-z0-9][a-z0-9-]*$/, 'org id must look like org_sunrise-bakery');
export const UserIdSchema = z.string().regex(/^usr_[a-z0-9][a-z0-9-]*$/);
export const DutyIdSchema = z.string().regex(/^[a-z][a-z0-9-]*$/);
export const SourceIdSchema = z.string().min(1);
export const IsoDateTimeSchema = z.iso.datetime({ offset: true });

export const CurrencySchema = z.enum(['PKR', 'AED', 'USD']);
export type Currency = z.infer<typeof CurrencySchema>;
export const RoleSchema = z.enum(['owner', 'accountant', 'viewer']);
export type Role = z.infer<typeof RoleSchema>;
export const EvidenceLabelSchema = z.enum(['measured', 'documented', 'unavailable']);

/**
 * Money is always integer minor units (paisa for PKR, fils for AED, cents for USD)
 * with an explicit currency. Floats are refused at the boundary.
 */
export const MoneySchema = z.object({
  amountMinor: z.number().int(),
  currency: CurrencySchema,
});
export type Money = z.infer<typeof MoneySchema>;

export const SourceRefSchema = z.object({
  id: SourceIdSchema,
  kind: z.enum(['mail', 'bank_row', 'calendar', 'document', 'computation']),
  label: z.string().optional(),
});
export type SourceRef = z.infer<typeof SourceRefSchema>;

export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

/** Local date (YYYY-MM-DD) of an instant in a fixed-offset timezone. */
export function localDateInTimezone(iso: string, offsetMinutes: number): string {
  const date = new Date(new Date(iso).getTime() + offsetMinutes * 60_000);
  return date.toISOString().slice(0, 10);
}
