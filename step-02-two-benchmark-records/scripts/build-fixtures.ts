/**
 * Reads the human-readable fixtures (EML, CSV, ICS, Markdown + YAML) and bundles them
 * into src/sources/fixture-data.generated.ts, which is the only fixture module the Worker
 * imports. Also validates every fixture and answer key against its Zod schema.
 *
 * Run with: npm run fixtures:build
 */
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  AnswerKeySchema,
  BuiltFixturesSchema,
  FixtureBankRowSchema,
  FixtureCalendarEntrySchema,
  FixtureDocumentSchema,
  FixtureMessageSchema,
  ScenarioFixtureSchema,
  TimelineItemSchema,
  type BuiltFixtures,
  type FixtureBankRow,
  type FixtureCalendarEntry,
  type FixtureDocument,
  type FixtureMessage,
  type ScenarioFixture,
  type TimelineItem,
} from '../src/contracts/fixtures.ts';
import { formatInstant, isValidCalendarDate } from '../src/money/calendar.ts';

const ROOT = join(import.meta.dirname, '..');
const FIXTURES = join(ROOT, 'fixtures');
const OUT = join(ROOT, 'src', 'sources', 'fixture-data.generated.ts');

function walk(dir: string, predicate: (path: string) => boolean): string[] {
  const result: string[] = [];
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return result;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) result.push(...walk(full, predicate));
    else if (predicate(full)) result.push(full);
  }
  return result.sort();
}

function parseAddress(value: string): { name?: string; email: string } {
  const m = /^\s*(?:"?([^"<]*)"?\s*)?<([^>]+)>\s*$/.exec(value);
  if (m) {
    const name = (m[1] ?? '').trim();
    return name ? { name, email: m[2]!.trim() } : { email: m[2]!.trim() };
  }
  return { email: value.trim() };
}

function parseEml(path: string, sourceId: string, offsetMinutes: number): FixtureMessage {
  const raw = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  const splitAt = raw.indexOf('\n\n');
  if (splitAt < 0) throw new Error(`EML without body: ${path}`);
  const headerText = raw.slice(0, splitAt);
  const body = raw.slice(splitAt + 2).trim();
  const headers = new Map<string, string>();
  let currentKey = '';
  for (const line of headerText.split('\n')) {
    if (/^[ \t]/.test(line) && currentKey) {
      headers.set(currentKey, `${headers.get(currentKey)} ${line.trim()}`);
      continue;
    }
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    currentKey = line.slice(0, idx).trim().toLowerCase();
    headers.set(currentKey, line.slice(idx + 1).trim());
  }
  const from = parseAddress(headers.get('from') ?? '');
  const to = (headers.get('to') ?? '')
    .split(',')
    .map((v) => parseAddress(v))
    .filter((v) => v.email);
  const dateHeader = headers.get('date');
  if (!dateHeader) throw new Error(`EML missing Date: ${path}`);
  const parsed = new Date(dateHeader);
  if (Number.isNaN(parsed.getTime())) throw new Error(`Invalid Date header in ${path}: ${dateHeader}`);
  const offset = offsetMinutes;
  const shifted = new Date(parsed.getTime() + offset * 60_000);
  const localDate = shifted.toISOString().slice(0, 10);
  const iso = formatInstant(localDate, shifted.getUTCHours(), shifted.getUTCMinutes(), offset);
  const tags = (headers.get('x-ledgerdesk-tags') ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  const attachments = [];
  if (headers.get('x-attachment-document')) {
    attachments.push({
      id: headers.get('x-attachment-id') ?? `att_${sourceId}`,
      filename: headers.get('x-attachment-filename') ?? 'attachment.pdf',
      documentId: headers.get('x-attachment-document')!,
    });
  }
  return FixtureMessageSchema.parse({
    sourceId,
    messageId: (headers.get('message-id') ?? '').replace(/^<|>$/g, ''),
    from,
    to,
    subject: headers.get('subject') ?? '',
    date: iso,
    body,
    attachments,
    tags,
  });
}

function parseBankCsv(path: string): FixtureBankRow[] {
  const lines = readFileSync(path, 'utf8').trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const header = lines[0]!.split(',');
  const rows: FixtureBankRow[] = [];
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const cells = line.split(',');
    const record: Record<string, string> = {};
    header.forEach((key, i) => (record[key.trim()] = (cells[i] ?? '').trim()));
    rows.push(
      FixtureBankRowSchema.parse({
        sourceId: record.source_id,
        arrivedAt: record.arrived_at,
        postedAt: record.posted_at,
        description: record.description,
        amountMinor: Number(record.amount_minor),
        currency: record.currency,
        balanceAfterMinor: Number(record.balance_after_minor),
      }),
    );
  }
  return rows;
}

function parseIcs(path: string, offsetMinutes: number): FixtureCalendarEntry[] {
  const lines = readFileSync(path, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const entries: FixtureCalendarEntry[] = [];
  let current: Record<string, string> | null = null;
  const icsDateToIso = (value: string): string => {
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})\d{2}$/.exec(value);
    if (!m) throw new Error(`Unsupported ICS date: ${value}`);
    const date = `${m[1]}-${m[2]}-${m[3]}`;
    if (!isValidCalendarDate(date)) throw new Error(`Invalid ICS date: ${value}`);
    return formatInstant(date, Number(m[4]), Number(m[5]), offsetMinutes);
  };
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      current = {};
      continue;
    }
    if (line === 'END:VEVENT') {
      if (!current) throw new Error(`Malformed ICS in ${path}`);
      entries.push(
        FixtureCalendarEntrySchema.parse({
          sourceId: current.UID,
          title: current.SUMMARY ?? '',
          start: icsDateToIso(current.DTSTART ?? ''),
          end: icsDateToIso(current.DTEND ?? current.DTSTART ?? ''),
          timezone: current.TZID ?? 'Asia/Karachi',
          private: current.CLASS === 'PRIVATE',
          description: (current.DESCRIPTION ?? '').replace(/\\n/g, '\n'),
          arrivedAt: current['X-ARRIVED-AT'] ?? '2027-03-01T00:00:00+05:00',
        }),
      );
      current = null;
      continue;
    }
    if (!current) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const left = line.slice(0, idx);
    const value = line.slice(idx + 1);
    const name = left.split(';')[0]!;
    const tzid = /TZID=([^;]+)/.exec(left)?.[1];
    if (tzid) current.TZID = tzid;
    current[name] = value;
  }
  return entries;
}

function parseDocument(path: string): FixtureDocument {
  const raw = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n+([\s\S]*)$/.exec(raw);
  if (!m) throw new Error(`Document missing YAML front matter: ${path}`);
  const meta = parseYaml(m[1]!) as Record<string, unknown>;
  const body = m[2]!.trim();
  return FixtureDocumentSchema.parse({ ...meta, body, metadata: meta.metadata ?? {} });
}

function buildScenario(id: string, version: number): ScenarioFixture {
  const dir = join(FIXTURES, id, `v${version}`);
  const scenarioYaml = parseYaml(readFileSync(join(dir, 'scenario.yaml'), 'utf8')) as {
    id: string;
    version: number;
    customer: ScenarioFixture['customer'];
  };
  const timelineRaw = parseYaml(readFileSync(join(dir, 'timeline.yaml'), 'utf8')) as unknown[];
  const timeline: TimelineItem[] = timelineRaw.map((item) => TimelineItemSchema.parse(item));
  const offset = scenarioYaml.customer.utcOffsetMinutes;

  // Map mail files to their stable source IDs from the timeline.
  const fileToSourceId = new Map<string, string>();
  for (const item of timeline) {
    if (item.file && item.kind === 'message' && !fileToSourceId.has(item.file)) {
      fileToSourceId.set(item.file, item.sourceId);
    }
  }
  const messages: FixtureMessage[] = [];
  for (const path of walk(join(dir, 'mail'), (p) => p.endsWith('.eml'))) {
    const rel = relative(dir, path).split(sep).join('/');
    const sourceId = fileToSourceId.get(rel);
    if (!sourceId) throw new Error(`Message ${rel} has no timeline entry`);
    messages.push(parseEml(path, sourceId, offset));
  }
  const bankRows = walk(join(dir, 'bank'), (p) => p.endsWith('.csv')).flatMap((p) => parseBankCsv(p));
  const calendar = walk(join(dir, 'calendar'), (p) => p.endsWith('.ics')).flatMap((p) => parseIcs(p, offset));
  const documents = walk(join(dir, 'documents'), (p) => !p.endsWith('.DS_Store')).map((p) => parseDocument(p));

  return ScenarioFixtureSchema.parse({
    id: scenarioYaml.id,
    version: scenarioYaml.version,
    customer: scenarioYaml.customer,
    startedAt: (parseYaml(readFileSync(join(dir, 'scenario.yaml'), 'utf8')) as { startedAt: string }).startedAt,
    endedAt: (parseYaml(readFileSync(join(dir, 'scenario.yaml'), 'utf8')) as { endedAt: string }).endedAt,
    timeline,
    messages,
    bankRows,
    calendar,
    documents,
  });
}

const scenarios: Record<string, ScenarioFixture> = {
  'reference-day': buildScenario('reference-day', 1),
  'quiet-days': buildScenario('quiet-days', 1),
  'crescent-sweets': buildScenario('crescent-sweets', 1),
};

const answerKeys: Record<string, BuiltFixtures['answerKeys'][string]> = {};
for (const path of walk(join(FIXTURES, 'answer-key'), (p) => p.endsWith('.yaml'))) {
  const parsed = AnswerKeySchema.parse(parseYaml(readFileSync(path, 'utf8')));
  answerKeys[`${parsed.scenario}@v${parsed.version}`] = parsed;
}

const built: BuiltFixtures = BuiltFixturesSchema.parse({
  generatedAt: '2026-12-22T09:00:00+05:00',
  scenarios,
  answerKeys,
});

const header = `// AUTO-GENERATED by scripts/build-fixtures.ts. Do not edit by hand.
// Source of truth: fixtures/ (EML, CSV, ICS, Markdown + YAML). Run: npm run fixtures:build
import type { BuiltFixtures } from '../contracts/fixtures.ts';

export const BUILT_FIXTURES: BuiltFixtures = ${JSON.stringify(built, null, 2)} as BuiltFixtures;
`;
mkdirSync(join(ROOT, 'src', 'sources'), { recursive: true });
writeFileSync(OUT, header, 'utf8');

const scenarioLine = Object.values(scenarios)
  .map((s) => `${s.id}@v${s.version}: ${s.timeline.length} timeline items, ${s.messages.length} messages, ${s.documents.length} documents`)
  .join('\n');
console.log(`Built fixtures -> ${relative(ROOT, OUT)}\n${scenarioLine}\nAnswer keys: ${Object.keys(answerKeys).join(', ')}`);
