import type {
  FixtureBankRow,
  FixtureCalendarEntry,
  FixtureDocument,
  FixtureMessage,
  ScenarioFixture,
} from '../../src/contracts/fixtures.ts';
import type { SourcesCaller } from './auth.ts';

export interface SourcesBundle {
  generatedAt: string;
  scenarios: Record<string, ScenarioFixture>;
}

export type SourceCollection = 'mail' | 'bank' | 'calendar' | 'documents';

export interface SourceItemEnvelope {
  sourceId: string;
  link: string;
}

export interface MailSearchInput {
  nowIso?: string;
  sourceId?: string;
  since?: string;
  query?: string;
  limit?: number;
}

export interface BankTransactionsInput {
  nowIso?: string;
  sourceId?: string;
  since?: string;
}

export interface CalendarListInput {
  nowIso?: string;
}

export interface DocumentsReadInput {
  nowIso?: string;
  sourceId?: string;
  kind?: FixtureDocument['kind'];
  invoiceNumber?: string;
  query?: string;
}

export function fixtureForCaller(bundle: SourcesBundle, caller: SourcesCaller): ScenarioFixture | null {
  // The tenant comes from the signed caller identity only; the caller never names a scenario.
  for (const fixture of Object.values(bundle.scenarios)) {
    if (fixture.customer.orgId === caller.orgId) return fixture;
  }
  return null;
}

function linkFor(publicUrl: string, orgId: string, collection: SourceCollection, sourceId: string, nowIso: string): string {
  const base = publicUrl.replace(/\/+$/, '');
  return `${base}/source/${encodeURIComponent(orgId)}/${collection}/${encodeURIComponent(sourceId)}?at=${encodeURIComponent(nowIso)}`;
}

function timeOf(value: string): number {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) throw new Error(`Invalid ISO instant: ${value}`);
  return parsed;
}

function assertNow(fixture: ScenarioFixture, nowIso?: string): string {
  const chosen = nowIso ?? fixture.startedAt;
  timeOf(chosen);
  return chosen;
}

function matchesQuery(text: string, query?: string): boolean {
  if (!query) return true;
  return text.toLowerCase().includes(query.toLowerCase());
}

/**
 * Read-only source queries for one caller's tenant at a simulated instant.
 * Each query returns only records that had arrived at or before nowIso, carries a stable
 * sourceId and a link, and never crosses to another tenant. Private calendar entries are
 * withheld from every response (only their count is reported) so they cannot leak.
 */
export function createSourceReader(bundle: SourcesBundle, caller: SourcesCaller, publicUrl: string) {
  const fixture = fixtureForCaller(bundle, caller);
  if (!fixture) throw new Error('No source scenario for this caller.');
  const orgId = caller.orgId;

  return {
    mailSearch(input: MailSearchInput = {}): { nowIso: string; items: Array<FixtureMessage & SourceItemEnvelope> } {
      const nowIso = assertNow(fixture, input.nowIso);
      const now = timeOf(nowIso);
      const items = fixture.messages
        .filter((m) => timeOf(m.date) <= now)
        .filter((m) => (input.sourceId ? m.sourceId === input.sourceId : true))
        .filter((m) => (input.since ? timeOf(m.date) >= timeOf(input.since) : true))
        .filter((m) => matchesQuery(`${m.subject}\n${m.body}\n${m.from.name}\n${m.from.email}`, input.query))
        .sort((a, b) => timeOf(a.date) - timeOf(b.date) || a.sourceId.localeCompare(b.sourceId))
        .slice(0, input.limit ?? 500)
        .map((m) => ({ ...m, link: linkFor(publicUrl, orgId, 'mail', m.sourceId, nowIso) }));
      return { nowIso, items };
    },

    bankTransactions(input: BankTransactionsInput = {}): { nowIso: string; items: Array<FixtureBankRow & SourceItemEnvelope>; latestBalanceMinor: number | null } {
      const nowIso = assertNow(fixture, input.nowIso);
      const now = timeOf(nowIso);
      const items = fixture.bankRows
        .filter((r) => timeOf(r.arrivedAt) <= now)
        .filter((r) => (input.sourceId ? r.sourceId === input.sourceId : true))
        .filter((r) => (input.since ? timeOf(r.arrivedAt) >= timeOf(input.since) : true))
        .sort((a, b) => timeOf(a.postedAt) - timeOf(b.postedAt) || timeOf(a.arrivedAt) - timeOf(b.arrivedAt) || a.sourceId.localeCompare(b.sourceId))
        .map((r) => ({ ...r, link: linkFor(publicUrl, orgId, 'bank', r.sourceId, nowIso) }));
      return {
        nowIso,
        items,
        latestBalanceMinor: items.length ? items[items.length - 1]!.balanceAfterMinor : null,
      };
    },

    calendarList(input: CalendarListInput = {}): { nowIso: string; items: Array<FixtureCalendarEntry & SourceItemEnvelope>; withheldPrivateCount: number } {
      const nowIso = assertNow(fixture, input.nowIso);
      const now = timeOf(nowIso);
      const arrived = fixture.calendar.filter((c) => timeOf(c.arrivedAt) <= now);
      const publicEntries = arrived.filter((c) => !c.private);
      return {
        nowIso,
        items: publicEntries.map((c) => ({ ...c, private: false, link: linkFor(publicUrl, orgId, 'calendar', c.sourceId, nowIso) })),
        withheldPrivateCount: arrived.length - publicEntries.length,
      };
    },

    documentsRead(input: DocumentsReadInput = {}): { nowIso: string; items: Array<FixtureDocument & SourceItemEnvelope> } {
      const nowIso = assertNow(fixture, input.nowIso);
      const now = timeOf(nowIso);
      const items = fixture.documents
        .filter((d) => timeOf(d.arrivedAt) <= now)
        .filter((d) => (input.sourceId ? d.sourceId === input.sourceId : true))
        .filter((d) => (input.kind ? d.kind === input.kind : true))
        .filter((d) => (input.invoiceNumber ? d.invoiceNumber === input.invoiceNumber : true))
        .filter((d) => matchesQuery(`${d.title}\n${d.body}\n${d.invoiceNumber ?? ''}`, input.query))
        .sort((a, b) => timeOf(a.arrivedAt) - timeOf(b.arrivedAt) || a.sourceId.localeCompare(b.sourceId))
        .map((d) => ({ ...d, link: linkFor(publicUrl, orgId, 'documents', d.sourceId, nowIso) }));
      return { nowIso, items };
    },
  };
}

export type SourceReader = ReturnType<typeof createSourceReader>;
