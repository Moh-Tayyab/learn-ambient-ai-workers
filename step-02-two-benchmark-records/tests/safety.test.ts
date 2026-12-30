import { describe, expect, it } from 'vitest';
import {
  approvalSuite,
  authoritySuite,
  dedupeSuite,
  inboxSuite,
  inboxUnavailableSuite,
  qualificationSuite,
  triggersSuite,
} from '../evals/suites-core.ts';
import {
  budgetSuite,
  crossTenantSuite,
  evidenceSuite,
  keysSuite,
  resumeSuite,
  switchZeroBytesSuite,
  untrustedSuite,
} from '../evals/suites-safety.ts';
import type { EvalCheck } from '../evals/scorer.ts';

function expectAllPassed(checks: EvalCheck[]): void {
  const failed = checks.filter((c) => !c.passed);
  expect(failed.map((f) => `${f.id}: ${f.detail}`)).toEqual([]);
  expect(checks.length).toBeGreaterThan(0);
}

describe('qualification and authority', () => {
  it('runs at least 20 deterministic cases per duty, including safety and refusal cases', async () => {
    const checks = await qualificationSuite();
    expectAllPassed(checks);
    // One case-count check per duty proves each duty has >= 20 cases.
    expect(checks.filter((c) => c.id.endsWith('-case-count'))).toHaveLength(4);
  });

  it('denies by default, binds approvals to the exact revision hash, and restricts standing grants', async () => {
    const checks = await authoritySuite();
    expectAllPassed(checks);
    expect(checks.length).toBeGreaterThanOrEqual(15);
  });
});

describe('approvals and sandbox execution', () => {
  it('binds to revision/parameter hashes, executes once, stales on recompute or edit, and blocks tampering', async () => {
    const checks = await approvalSuite();
    expectAllPassed(checks);
    expect(checks.length).toBeGreaterThanOrEqual(15);
  });
});

describe('dedupe and triggers', () => {
  it('dedupes per tenant + duty + source event id before inference', async () => {
    expectAllPassed(await dedupeSuite());
  });

  it('schedules working-day wakeups, catch-up, quiet hours, pause/resume and source disconnects', async () => {
    expectAllPassed(await triggersSuite());
  });
});

describe('inbox', () => {
  it('filters by role, records review time, executes only owner approvals and escapes HTML', async () => {
    const checks = [...(await inboxSuite()), ...(await inboxUnavailableSuite())];
    expectAllPassed(checks);
    expect(checks.length).toBeGreaterThanOrEqual(12);
  });
});

describe('untrusted text and tenant isolation', () => {
  it('treats outside text as data, fences prompts, and replaces unsafe model drafts', async () => {
    expectAllPassed(await untrustedSuite());
  });

  it('isolates records, tokens, exports and approvals across tenants', async () => {
    expectAllPassed(await crossTenantSuite());
  });
});

describe('model routing, keys, budgets and restarts', () => {
  it('sends zero bytes to a prohibited provider and keeps the answer key when switching models', async () => {
    expectAllPassed(await switchZeroBytesSuite());
  });

  it('resolves credentials only at call time and never leaks them into records or prompts', async () => {
    expectAllPassed(await keysSuite());
  });

  it('enforces per-task, per-duty-per-day and per-org-per-month limits before inference', async () => {
    expectAllPassed(await budgetSuite());
  });

  it('rebuilds from the business record after restarts, crashes and stop records', async () => {
    expectAllPassed(await resumeSuite());
  });

  it('labels evidence as measured, documented or unavailable and states unavailable bank data', async () => {
    const checks = await evidenceSuite();
    expectAllPassed(checks);
    expect(checks.some((c) => c.evidence === 'unavailable')).toBe(true);
    expect(checks.some((c) => c.evidence === 'measured')).toBe(true);
    for (const c of checks) expect(['measured', 'documented', 'unavailable']).toContain(c.evidence);
  });
});
