import type {
  CustomerSchema,
  FixtureBankRow,
  FixtureCalendarEntry,
  FixtureDocument,
  FixtureMessage,
  ScenarioFixture,
  TimelineItem,
} from '../contracts/fixtures.ts';
import {
  FixtureBankRowSchema,
  FixtureCalendarEntrySchema,
  FixtureDocumentSchema,
  FixtureMessageSchema,
} from '../contracts/fixtures.ts';
import type { RecordStore } from '../records/store.ts';

export interface MailQuery {
  sourceId?: string;
  since?: string;
  limit?: number;
}
export interface BankQuery {
  sourceId?: string;
  since?: string;
}
export interface CalendarQuery {
  includePrivate?: boolean;
}
export interface DocumentQuery {
  sourceId?: string;
  kind?: FixtureDocument['kind'];
  invoiceNumber?: string;
}

/**
 * Read-only view of one tenant's four sources at a simulated instant.
 * Mail, bank, calendar and documents are the only inputs; none of them can execute anything.
 */
export interface SourceReader {
  readonly nowIso: string;
  readonly orgId: string;
  readonly customer: CustomerSchema;
  mailSearch(query?: MailQuery): FixtureMessage[];
  bankTransactions(query?: BankQuery): FixtureBankRow[];
  calendarList(query?: CalendarQuery): FixtureCalendarEntry[];
  documentsRead(query?: DocumentQuery): FixtureDocument[];
  timelineUntil(): TimelineItem[];
}

/**
 * Read-only source boundary for one tenant. Fixture replay uses bundled scenarios; a real
 * provisioned tenant uses ProvisionedSources backed by connector-ingested source records.
 * Neither implementation can execute anything; they only supply data to the engine.
 */
export interface TenantSources {
  readonly orgId: string;
  readonly customer: CustomerSchema;
  readonly startedAt: string;
  readonly timeline: TimelineItem[];
  at(nowIso: string, options?: { includePrivate?: boolean }): SourceReader;
  latestBankRow(nowIso: string): FixtureBankRow | null;
  contentForTimelineItem(
    item: TimelineItem,
    nowIso: string,
  ): FixtureMessage | FixtureBankRow | FixtureCalendarEntry | FixtureDocument | null;
}

export class ScenarioSources implements TenantSources {
  private readonly scenario: ScenarioFixture;
  constructor(scenario: ScenarioFixture) {
    this.scenario = scenario;
  }

  get fixture(): ScenarioFixture {
    return this.scenario;
  }

  get orgId(): string {
    return this.scenario.customer.orgId;
  }

  get customer(): CustomerSchema {
    return this.scenario.customer;
  }

  get startedAt(): string {
    return this.scenario.startedAt;
  }

  get timeline(): TimelineItem[] {
    return this.scenario.timeline;
  }

  at(nowIso: string, options: { includePrivate?: boolean } = {}): SourceReader {
    const scenario = this.scenario;
    const now = Date.parse(nowIso);
    const traveled = (iso: string) => Date.parse(iso) <= now;

    const reader: SourceReader = {
      nowIso,
      orgId: scenario.customer.orgId,
      customer: scenario.customer,
      mailSearch(query = {}) {
        return scenario.messages
          .filter((m) => traveled(m.date))
          .filter((m) => (query.sourceId ? m.sourceId === query.sourceId : true))
          .filter((m) => (query.since ? Date.parse(m.date) >= Date.parse(query.since) : true))
          .sort((a, b) => Date.parse(a.date) - Date.parse(b.date) || a.sourceId.localeCompare(b.sourceId))
          .slice(0, query.limit ?? 500);
      },
      bankTransactions(query = {}) {
        return scenario.bankRows
          .filter((r) => traveled(r.arrivedAt))
          .filter((r) => (query.sourceId ? r.sourceId === query.sourceId : true))
          .filter((r) => (query.since ? Date.parse(r.arrivedAt) >= Date.parse(query.since) : true))
          .sort((a, b) => Date.parse(a.postedAt) - Date.parse(b.postedAt));
      },
      calendarList(query = {}) {
        return scenario.calendar
          .filter((c) => traveled(c.arrivedAt))
          .filter((c) => (query.includePrivate === false ? !c.private : true));
      },
      documentsRead(query = {}) {
        return scenario.documents
          .filter((d) => traveled(d.arrivedAt))
          .filter((d) => (query.sourceId ? d.sourceId === query.sourceId : true))
          .filter((d) => (query.kind ? d.kind === query.kind : true))
          .filter((d) => (query.invoiceNumber ? d.invoiceNumber === query.invoiceNumber : true));
      },
      timelineUntil() {
        return scenario.timeline.filter((item) => traveled(item.at));
      },
    };
    void options;
    return reader;
  }

  /** Latest bank row at or before `nowIso`, or null when no balance is available. */
  latestBankRow(nowIso: string): FixtureBankRow | null {
    const rows = this.at(nowIso).bankTransactions();
    return rows.length ? rows[rows.length - 1]! : null;
  }

  /** The source content behind a timeline event, if the event is a message, bank row, calendar or document. */
  contentForTimelineItem(item: TimelineItem, nowIso: string): FixtureMessage | FixtureBankRow | FixtureCalendarEntry | FixtureDocument | null {
    const reader = this.at(nowIso);
    switch (item.kind) {
      case 'message':
        return reader.mailSearch({ sourceId: item.sourceId }).find((m) => m.sourceId === item.sourceId) ?? null;
      case 'bank_row':
        return reader.bankTransactions({ sourceId: item.sourceId }).find((r) => r.sourceId === item.sourceId) ?? null;
      case 'calendar_change':
        return reader.calendarList().find((c) => c.sourceId === item.sourceId) ?? null;
      case 'document_change':
        return reader.documentsRead({ sourceId: item.sourceId })[0] ?? null;
      default:
        return null;
    }
  }
}

export function scenarioSources(fixture: ScenarioFixture): ScenarioSources {
  return new ScenarioSources(fixture);
}

export interface ProvisionedSourceData {
  messages: FixtureMessage[];
  bankRows: FixtureBankRow[];
  calendar: FixtureCalendarEntry[];
  documents: FixtureDocument[];
}

export function emptyProvisionedSourceData(): ProvisionedSourceData {
  return { messages: [], bankRows: [], calendar: [], documents: [] };
}

/**
 * Sources for a real provisioned tenant. Connector ingestion stores source records in
 * tenant-scoped tables; this class is constructed from those rows (never from fixtures).
 * Until a connector has delivered rows, readers return empty data and the brief honestly
 * reports that the bank feed is unavailable.
 */
export class ProvisionedSources implements TenantSources {
  readonly customer: CustomerSchema;
  readonly startedAt: string;
  private readonly data: ProvisionedSourceData;

  constructor(customer: CustomerSchema, startedAt: string, data: ProvisionedSourceData = emptyProvisionedSourceData()) {
    this.customer = customer;
    this.startedAt = startedAt;
    this.data = data;
  }

  get orgId(): string {
    return this.customer.orgId;
  }

  get timeline(): TimelineItem[] {
    const items: TimelineItem[] = [
      ...this.data.messages.map((m): TimelineItem => ({ at: m.date, kind: 'message', sourceId: m.sourceId, description: 'Connector mail' })),
      ...this.data.bankRows.map((r): TimelineItem => ({ at: r.arrivedAt, kind: 'bank_row', sourceId: r.sourceId, description: 'Connector bank row' })),
      ...this.data.calendar.map((c): TimelineItem => ({ at: c.arrivedAt, kind: 'calendar_change', sourceId: c.sourceId, description: 'Connector calendar entry' })),
      ...this.data.documents.map((d): TimelineItem => ({ at: d.arrivedAt, kind: 'document_change', sourceId: d.sourceId, description: 'Connector document' })),
    ];
    return items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.sourceId.localeCompare(b.sourceId));
  }

  at(nowIso: string, options: { includePrivate?: boolean } = {}): SourceReader {
    const customer = this.customer;
    const data = this.data;
    const now = Date.parse(nowIso);
    const traveled = (iso: string) => Date.parse(iso) <= now;
    return {
      nowIso,
      orgId: customer.orgId,
      customer,
      mailSearch(query = {}) {
        return data.messages
          .filter((m) => traveled(m.date))
          .filter((m) => (query.sourceId ? m.sourceId === query.sourceId : true))
          .filter((m) => (query.since ? Date.parse(m.date) >= Date.parse(query.since) : true))
          .sort((a, b) => Date.parse(a.date) - Date.parse(b.date) || a.sourceId.localeCompare(b.sourceId))
          .slice(0, query.limit ?? 500);
      },
      bankTransactions(query = {}) {
        return data.bankRows
          .filter((r) => traveled(r.arrivedAt))
          .filter((r) => (query.sourceId ? r.sourceId === query.sourceId : true))
          .filter((r) => (query.since ? Date.parse(r.arrivedAt) >= Date.parse(query.since) : true))
          .sort((a, b) => Date.parse(a.postedAt) - Date.parse(b.postedAt));
      },
      calendarList(query = {}) {
        const includePrivate = query.includePrivate ?? options.includePrivate ?? true;
        return data.calendar
          .filter((c) => traveled(c.arrivedAt))
          .filter((c) => (includePrivate === false ? !c.private : true));
      },
      documentsRead(query = {}) {
        return data.documents
          .filter((d) => traveled(d.arrivedAt))
          .filter((d) => (query.sourceId ? d.sourceId === query.sourceId : true))
          .filter((d) => (query.kind ? d.kind === query.kind : true))
          .filter((d) => (query.invoiceNumber ? d.invoiceNumber === query.invoiceNumber : true));
      },
      timelineUntil() {
        return data.messages
          .filter((m) => traveled(m.date))
          .map((m): TimelineItem => ({ at: m.date, kind: 'message', sourceId: m.sourceId }))
          .concat(data.bankRows.filter((r) => traveled(r.arrivedAt)).map((r): TimelineItem => ({ at: r.arrivedAt, kind: 'bank_row', sourceId: r.sourceId })))
          .concat(data.calendar.filter((c) => traveled(c.arrivedAt)).map((c): TimelineItem => ({ at: c.arrivedAt, kind: 'calendar_change', sourceId: c.sourceId })))
          .concat(data.documents.filter((d) => traveled(d.arrivedAt)).map((d): TimelineItem => ({ at: d.arrivedAt, kind: 'document_change', sourceId: d.sourceId })))
          .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.sourceId.localeCompare(b.sourceId));
      },
    };
  }

  latestBankRow(nowIso: string): FixtureBankRow | null {
    const rows = this.at(nowIso).bankTransactions();
    return rows.length ? rows[rows.length - 1]! : null;
  }

  contentForTimelineItem(
    item: TimelineItem,
    nowIso: string,
  ): FixtureMessage | FixtureBankRow | FixtureCalendarEntry | FixtureDocument | null {
    const reader = this.at(nowIso);
    switch (item.kind) {
      case 'message':
        return reader.mailSearch({ sourceId: item.sourceId }).find((m) => m.sourceId === item.sourceId) ?? null;
      case 'bank_row':
        return reader.bankTransactions({ sourceId: item.sourceId }).find((r) => r.sourceId === item.sourceId) ?? null;
      case 'calendar_change':
        return reader.calendarList().find((c) => c.sourceId === item.sourceId) ?? null;
      case 'document_change':
        return reader.documentsRead({ sourceId: item.sourceId })[0] ?? null;
      default:
        return null;
    }
  }
}

/**
 * Loads every connector-ingested source record for one tenant from the business record.
 * Each row is re-validated before use so a malformed stored row cannot enter the engine.
 */
export async function loadProvisionedSources(
  store: RecordStore,
  customer: CustomerSchema,
  startedAt: string,
): Promise<ProvisionedSources> {
  const orgId = customer.orgId;
  const [rawMessages, rawBankRows, rawCalendar, rawDocuments] = await Promise.all([
    store.list<unknown>('source_mail', orgId),
    store.list<unknown>('source_bank_rows', orgId),
    store.list<unknown>('source_calendar', orgId),
    store.list<unknown>('source_documents', orgId),
  ]);
  const data: ProvisionedSourceData = {
    messages: rawMessages.map((m) => FixtureMessageSchema.parse(m)),
    bankRows: rawBankRows.map((r) => FixtureBankRowSchema.parse(r)),
    calendar: rawCalendar.map((c) => FixtureCalendarEntrySchema.parse(c)),
    documents: rawDocuments.map((d) => FixtureDocumentSchema.parse(d)),
  };
  return new ProvisionedSources(customer, startedAt, data);
}
