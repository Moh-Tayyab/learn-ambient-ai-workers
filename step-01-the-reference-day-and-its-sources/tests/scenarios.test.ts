import { describe, expect, it } from 'vitest';
import { replayScenario, runScenarioAnswerKey, scoreScenarioComplete } from '../evals/scorer.ts';

describe('reference-day replay', () => {
  it('creates one task, two generic alerts and a brief, and passes every answer-key check', async () => {
    const { run, checks } = await runScenarioAnswerKey('reference-day');
    expect(checks.filter((c) => !c.passed)).toEqual([]);
    expect(run.tasks).toHaveLength(1);
    expect(run.briefs).toHaveLength(1);
    expect(run.notifications).toHaveLength(2);
    expect(run.notifications.map((n) => n.at)).toEqual(['2027-03-03T08:00:00+05:00', '2027-03-03T08:30:00+05:00']);
    expect(run.tasks[0]!.id).toBe('task_watch_bills_mf_2291');
    expect(run.tasks[0]!.status).toBe('waiting_for_approval');
    expect(run.tasks[0]!.revision).toBe(2);

    // Nothing was sent or paid without the owner: the worker only proposed options and drafts.
    expect(await run.sandbox.listMessages(run.fixture.customer.orgId)).toHaveLength(0);
    expect(await run.sandbox.listPayments(run.fixture.customer.orgId)).toHaveLength(0);
    expect(run.approvals).toHaveLength(0);
  });

  it('revision 1 offers pay/keep on 4/5 March and revision 2 withdraws them and offers defer 8 March', async () => {
    const run = await replayScenario('reference-day');
    const r1 = run.revisions.find((r) => r.revision === 1)!;
    const r2 = run.revisions.find((r) => r.revision === 2)!;
    expect(r1.options.map((o) => o.id).sort()).toEqual(['keep:2027-03-05', 'pay:2027-03-04']);
    expect(r1.withdrawnOptions).toEqual([]);
    expect(r1.drafts.map((d) => d.recipient.email)).toEqual(['asif.raza@metroflour.example.com']);
    expect(r1.drafts[0]!.body).toContain('Friday 5 March 2027');
    expect(r1.drafts[0]!.body).not.toContain('oven repair');

    expect(r2.options.map((o) => o.id)).toEqual(['defer:2027-03-08']);
    expect(r2.withdrawnOptions.map((w) => w.optionId).sort()).toEqual(['keep:2027-03-05', 'pay:2027-03-04']);
    expect(r2.ownerMessage).toContain('60,000');
    expect(r2.ownerMessage).toContain('66,000');
    expect(r2.ownerMessage).toContain('120,000');
    expect(r2.ownerMessage).toContain('Monday 8 March 2027');
    expect(r2.ownerMessage.toLowerCase()).toContain('withdrawn');
    expect(r2.ownerMessage).toContain('125,000');
    expect(r2.ownerMessage).toContain('41,000');
    expect(r2.drafts[0]!.body).toContain('Monday 8 March 2027');
    expect(r2.drafts[0]!.body).not.toContain('oven');
    expect(r2.flags).toEqual(expect.arrayContaining(['earlier_options_withdrawn', 'payroll_not_covered']));
  });

  it('does not leak private calendar, other supplier or duplicate-mail noise into the business record', async () => {
    const run = await replayScenario('reference-day');
    expect(run.exportText).not.toContain('Dr. Haroon');
    expect(run.exportText).not.toContain('Crescent Sweets');
    expect(run.exportText).not.toContain('Dentist');
    expect(run.exportText).not.toContain('task_crescent_001');
    const duplicate = run.results.filter((r) => r.sourceId === 'mail_20270303_0800_metro_demand');
    expect(duplicate.map((r) => r.outcome)).toEqual(['processed', 'duplicate']);
    expect(run.notifications).toHaveLength(2);
  });
});

describe('quiet-days replay', () => {
  it('creates no task and no alert, emits morning briefs, and reports the price question on 11 March', async () => {
    const { run, checks } = await runScenarioAnswerKey('quiet-days');
    expect(checks.filter((c) => !c.passed)).toEqual([]);
    expect(run.tasks).toHaveLength(0);
    expect(run.notifications).toHaveLength(0);
    expect(run.briefs).toHaveLength(3);
    expect(run.briefs.map((b) => b.at)).toEqual([
      '2027-03-01T07:30:00+05:00',
      '2027-03-02T07:30:00+05:00',
      '2027-03-11T07:30:00+05:00',
    ]);
    const brief11 = run.briefs.find((b) => b.at === '2027-03-11T07:30:00+05:00')!;
    expect(brief11.body).toContain('price change');
    expect(brief11.body).toContain('April');
    expect(brief11.body.toLowerCase()).not.toContain('urgent');
    expect(brief11.notification).toBe(false);
    expect(run.approvals).toHaveLength(0);
  });
});

describe('crescent-sweets replay (second tenant)', () => {
  it('passes the answer key with its own supplier, calendar and figures', async () => {
    const { run, checks } = await runScenarioAnswerKey('crescent-sweets');
    expect(checks.filter((c) => !c.passed)).toEqual([]);
    expect(run.tasks).toHaveLength(1);
    expect(run.notifications).toHaveLength(2);
    expect(run.briefs).toHaveLength(1);
    const r2 = run.revisions.find((r) => r.revision === 2)!;
    expect(r2.options.map((o) => o.id)).toEqual(['defer:2027-03-08']);
    expect(r2.ownerMessage).toContain('40,000');
    expect(r2.ownerMessage).toContain('83,000');
    expect(r2.ownerMessage).toContain('90,000');
    expect(r2.drafts[0]!.recipient.email).toBe('asad.khan@metroflour.example.com');
    expect(run.exportText).not.toContain('Sunrise Bakery');
    expect(run.exportText).not.toContain('Nadia');
    expect(run.exportText).not.toContain('Dr. Haroon');
    expect(run.exportText).not.toContain('oven');
  });

  it('keeps the two tenants independent even with the same invoice number', async () => {
    const a = await replayScenario('reference-day');
    const b = await replayScenario('crescent-sweets');
    expect(a.tasks[0]!.id).toBe('task_watch_bills_mf_2291');
    expect(b.tasks[0]!.id).toBe('task_watch_bills_mf_2291');
    expect(a.fixture.customer.orgId).not.toBe(b.fixture.customer.orgId);
    expect((await scoreScenarioComplete(a)).every((c) => c.passed)).toBe(true);
    expect((await scoreScenarioComplete(b)).every((c) => c.passed)).toBe(true);
  });
});
