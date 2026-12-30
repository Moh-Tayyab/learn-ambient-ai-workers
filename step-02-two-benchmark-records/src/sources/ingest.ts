import { z } from 'zod';
import {
  FixtureBankRowSchema,
  FixtureCalendarEntrySchema,
  FixtureDocumentSchema,
  FixtureMessageSchema,
  type FixtureBankRow,
  type FixtureCalendarEntry,
  type FixtureDocument,
  type FixtureMessage,
} from '../contracts/fixtures.ts';
import type { RecordStore, TenantTable } from '../records/store.ts';

export type SourceKind = 'mail' | 'bank' | 'document' | 'calendar';

export type SourcePayload =
  | { kind: 'mail'; record: FixtureMessage }
  | { kind: 'bank'; record: FixtureBankRow }
  | { kind: 'document'; record: FixtureDocument }
  | { kind: 'calendar'; record: FixtureCalendarEntry };

const PAYLOAD_SCHEMAS = {
  mail: FixtureMessageSchema,
  bank: FixtureBankRowSchema,
  document: FixtureDocumentSchema,
  calendar: FixtureCalendarEntrySchema,
} as const;

export const SOURCE_TABLES: Record<SourceKind, TenantTable> = {
  mail: 'source_mail',
  bank: 'source_bank_rows',
  document: 'source_documents',
  calendar: 'source_calendar',
};

export type ParseSourcePayloadResult =
  | { ok: true; payload: SourcePayload }
  | { ok: false; issues: z.core.$ZodIssue[] };

/**
 * Validates connector content against the same schema the engine reads. The payload's
 * sourceId must equal the event's sourceId so an event can never point at another record.
 */
export function parseSourcePayload(kind: SourceKind, sourceId: string, raw: unknown): ParseSourcePayloadResult {
  const parsed = PAYLOAD_SCHEMAS[kind].safeParse(raw);
  if (!parsed.success) return { ok: false, issues: parsed.error.issues };
  const record = parsed.data;
  if (record.sourceId !== sourceId) {
    return {
      ok: false,
      issues: [
        {
          code: 'custom',
          path: ['sourceId'],
          message: `payload.sourceId must match event sourceId ${sourceId}`,
        } as z.core.$ZodIssue,
      ],
    };
  }
  switch (kind) {
    case 'mail':
      return { ok: true, payload: { kind, record: record as FixtureMessage } };
    case 'bank':
      return { ok: true, payload: { kind, record: record as FixtureBankRow } };
    case 'document':
      return { ok: true, payload: { kind, record: record as FixtureDocument } };
    case 'calendar':
      return { ok: true, payload: { kind, record: record as FixtureCalendarEntry } };
  }
}

/** Stores a validated connector record in its tenant-scoped source table (idempotent by sourceId). */
export async function persistSourcePayload(store: RecordStore, orgId: string, payload: SourcePayload): Promise<void> {
  await store.put(SOURCE_TABLES[payload.kind], orgId, payload.record.sourceId, payload.record);
}
