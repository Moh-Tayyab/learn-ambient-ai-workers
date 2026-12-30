import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  AnswerKeySchema,
  BuiltFixturesSchema,
  ScenarioFixtureSchema,
  TimelineItemSchema,
  type AnswerKey,
  type ScenarioFixture,
} from '../src/contracts/fixtures.ts';
import { BUILT_FIXTURES } from '../src/sources/fixture-data.generated.ts';

const ROOT = join(import.meta.dirname, '..');
const FIXTURES = join(ROOT, 'fixtures');
const EMAIL_RE = /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const RESERVED = ['example.com', 'example.org', 'example.net', 'test', 'example', 'invalid', 'localhost'];

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else files.push(full);
  }
  return files.sort();
}

function isReserved(domain: string): boolean {
  const d = domain.toLowerCase().replace(/\.$/, '');
  return RESERVED.some((r) => d === r || d.endsWith(`.${r}`));
}

function collectStrings(value: unknown, output: string[] = []): string[] {
  if (typeof value === 'string') output.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, output);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) collectStrings(item, output);
  return output;
}

function rawTimeline(scenario: string): Array<ReturnType<typeof TimelineItemSchema.parse>> {
  const raw = parseYaml(readFileSync(join(FIXTURES, scenario, 'v1', 'timeline.yaml'), 'utf8')) as unknown[];
  return raw.map((item) => TimelineItemSchema.parse(item));
}

describe('frozen fixtures and answer keys', () => {
  it('every fixture and answer key validates against its Zod 4 schema', () => {
    const rebuilt = BuiltFixturesSchema.parse(BUILT_FIXTURES);
    expect(Object.keys(rebuilt.scenarios).sort()).toEqual(['crescent-sweets', 'quiet-days', 'reference-day']);
    expect(Object.keys(rebuilt.answerKeys).sort()).toEqual([
      'crescent-sweets@v1',
      'quiet-days@v1',
      'reference-day@v1',
    ]);
    for (const fixture of Object.values(rebuilt.scenarios)) {
      expect(ScenarioFixtureSchema.parse(fixture)).toEqual(fixture);
      expect(fixture.version).toBe(1);
    }
    for (const [id, key] of Object.entries(rebuilt.answerKeys)) {
      const parsed = AnswerKeySchema.parse(key);
      expect(parsed.scenario).toBe(id.split('@')[0]);
      expect(parsed.version).toBe(1);
    }
  });

  it('every timeline file exists and every source ID named in an answer key is on its timeline', () => {
    for (const scenario of ['reference-day', 'quiet-days', 'crescent-sweets']) {
      const versionDir = join(FIXTURES, scenario, 'v1');
      const timeline = rawTimeline(scenario);
      for (const item of timeline) {
        if (item.file) expect(existsSync(join(versionDir, item.file)), `${scenario}: ${item.file}`).toBe(true);
      }
      const sourceIds = new Set(timeline.map((item) => item.sourceId));
      const key = BUILT_FIXTURES.answerKeys[`${scenario}@v1`] as AnswerKey;
      const keyStrings = collectStrings(key).filter((s) => /^(?:mail|txn|bank|doc|sched|restart|cal)_[a-z0-9_]+$/i.test(s));
      for (const sourceId of keyStrings) expect(sourceIds.has(sourceId), `${scenario}: ${sourceId}`).toBe(true);
    }
  });

  it('the 08:01 duplicate shares the 08:00 email source ID and Message-ID; no routine item does', () => {
    const timeline = rawTimeline('reference-day');
    const first = timeline.find((item) => item.at === '2027-03-03T08:00:00+05:00' && item.kind === 'message');
    const duplicate = timeline.find((item) => item.at === '2027-03-03T08:01:00+05:00' && item.kind === 'message');
    expect(first?.sourceId).toBe('mail_20270303_0800_metro_demand');
    expect(duplicate?.sourceId).toBe(first?.sourceId);
    expect(duplicate?.file).toBe(first?.file);
    expect(existsSync(join(FIXTURES, 'reference-day', 'v1', first!.file!))).toBe(true);
    const raw = readFileSync(join(FIXTURES, 'reference-day', 'v1', first!.file!), 'utf8');
    const messageId = /^Message-ID:\s*<([^>]+)>/im.exec(raw)?.[1];
    expect(messageId).toBe('metro-demand-mf-2291-20270303-0800@metroflour.example.com');

    const fixture = BUILT_FIXTURES.scenarios['reference-day'] as ScenarioFixture;
    const matching = fixture.messages.filter((m) => m.sourceId === first!.sourceId);
    expect(matching).toHaveLength(1);
    expect(matching[0]!.messageId).toBe(messageId);

    const routineIds = fixture.messages.filter((m) => m.sourceId.includes('_r') || m.sourceId.includes('routine'));
    expect(routineIds.length).toBeGreaterThanOrEqual(49);
    expect(new Set(routineIds.map((m) => m.sourceId)).size).toBe(routineIds.length);
    expect(new Set(routineIds.map((m) => m.messageId)).size).toBe(routineIds.length);
    expect(routineIds.some((m) => m.sourceId === first!.sourceId || m.messageId === messageId)).toBe(false);
  });

  it('every amount is integer minor units with an explicit currency and the reference-day figures match the page', () => {
    const reference = BUILT_FIXTURES.scenarios['reference-day'] as ScenarioFixture;
    for (const row of reference.bankRows) {
      expect(Number.isInteger(row.amountMinor)).toBe(true);
      expect(Number.isInteger(row.balanceAfterMinor)).toBe(true);
      expect(row.balanceAfterMinor).toBeGreaterThanOrEqual(0);
      expect(['PKR', 'AED', 'USD']).toContain(row.currency);
    }
    for (const doc of reference.documents) {
      if (doc.amountMinor !== undefined) {
        expect(Number.isInteger(doc.amountMinor)).toBe(true);
        expect(doc.currency).toBeDefined();
      }
      if (doc.currency !== undefined) expect(doc.amountMinor).toBeDefined();
    }
    expect(Number.isInteger(reference.customer.payroll.amountMinor)).toBe(true);
    expect(reference.customer.payroll.amountMinor).toBe(12_000_000);
    const gulf = reference.documents.find((d) => d.sourceId === 'doc_gulfpack_invoice_gp_8841');
    expect(gulf?.amountMinor).toBe(360_000);
    expect(gulf?.currency).toBe('AED');

    const key = BUILT_FIXTURES.answerKeys['reference-day@v1'] as AnswerKey;
    expect(key.benchmark.expectedFiguresMinor).toEqual({
      balance_initial: 21_000_000,
      invoice_mf_2291: 8_400_000,
      payroll: 12_000_000,
      pay_early_balance_after_at_0800: 12_600_000,
      oven_repair: 6_000_000,
      balance_after_oven_repair: 15_000_000,
      balance_on_payday_if_paid_this_week: 6_600_000,
      forecast_card_settlements: 9_500_000,
      defer_balance_before_payment: 12_500_000,
      defer_balance_after_payment: 4_100_000,
    });
    for (const value of Object.values(key.benchmark.expectedFiguresMinor)) expect(Number.isInteger(value)).toBe(true);
  });

  it('no fixture file holds an email address outside reserved synthetic domains', () => {
    const files = walk(FIXTURES).filter((p) => !p.endsWith('.DS_Store'));
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(EMAIL_RE)) {
        expect(isReserved(match[1]!), `${file}: ${match[0]}`).toBe(true);
      }
    }
  });
});
