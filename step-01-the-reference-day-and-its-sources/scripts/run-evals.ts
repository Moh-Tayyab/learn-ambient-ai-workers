import { runScenarioAnswerKey, type EvalCheck } from '../evals/scorer.ts';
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
import { BUILT_FIXTURES } from '../src/sources/fixture-data.generated.ts';

const SCENARIOS = Object.keys(BUILT_FIXTURES.scenarios);

const jsonOnly = process.argv.includes('--json');

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + ' '.repeat(width - text.length);
}

async function main(): Promise<void> {
  const suites: Array<{ name: string; run: () => Promise<EvalCheck[]> }> = [
    { name: 'answer-key:reference-day', run: async () => (await runScenarioAnswerKey('reference-day')).checks },
    { name: 'answer-key:quiet-days', run: async () => (await runScenarioAnswerKey('quiet-days')).checks },
    { name: 'answer-key:crescent-sweets', run: async () => (await runScenarioAnswerKey('crescent-sweets')).checks },
    { name: 'qualification', run: qualificationSuite },
    { name: 'authority', run: authoritySuite },
    { name: 'approval', run: approvalSuite },
    { name: 'dedupe', run: dedupeSuite },
    { name: 'triggers', run: triggersSuite },
    { name: 'inbox', run: async () => [...(await inboxSuite()), ...(await inboxUnavailableSuite())] },
    { name: 'untrusted', run: untrustedSuite },
    { name: 'cross-tenant', run: crossTenantSuite },
    { name: 'switch-zero-bytes', run: switchZeroBytesSuite },
    { name: 'keys', run: keysSuite },
    { name: 'budget', run: budgetSuite },
    { name: 'resume', run: resumeSuite },
    { name: 'evidence', run: evidenceSuite },
  ];

  const all: EvalCheck[] = [];
  const results: Array<{ name: string; checks: EvalCheck[] }> = [];

  for (const suite of suites) {
    let checks: EvalCheck[];
    try {
      checks = await suite.run();
    } catch (error) {
      checks = [
        {
          id: `${suite.name}:suite-crashed`,
          suite: suite.name,
          passed: false,
          evidence: 'measured',
          detail: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        },
      ];
    }
    results.push({ name: suite.name, checks });
    all.push(...checks);
  }

  const failed = all.filter((c) => !c.passed);
  const evidence = { measured: 0, documented: 0, unavailable: 0 } as Record<EvalCheck['evidence'], number>;
  for (const check of all) evidence[check.evidence] += 1;

  const minCaseRequirements: Array<{ suite: string; min: number; actual: number }> = [
    { suite: 'qualification', min: 19, actual: countSuite(results, 'qualification') },
    { suite: 'authority', min: 15, actual: countSuite(results, 'authority') },
    { suite: 'approval', min: 15, actual: countSuite(results, 'approval') },
    { suite: 'inbox', min: 12, actual: countSuite(results, 'inbox') },
  ];

  if (jsonOnly) {
    console.log(
      JSON.stringify(
        {
          passed: failed.length === 0,
          total: all.length,
          failed: failed.length,
          evidence,
          suites: results.map((r) => ({
            name: r.name,
            checks: r.checks.length,
            failed: r.checks.filter((c) => !c.passed).length,
          })),
          failures: failed,
        },
        null,
        2,
      ),
    );
  } else {
    console.log('Ledger Desk ambient worker — eval report');
    console.log(`Scenarios: ${SCENARIOS.join(', ')}`);
    console.log('');
    console.log(`${pad('suite', 30)} ${pad('checks', 8)} ${pad('failed', 8)} evidence`);
    console.log(`${'-'.repeat(30)} ${'-'.repeat(8)} ${'-'.repeat(8)} ${'-'.repeat(24)}`);
    for (const result of results) {
      const suiteFailed = result.checks.filter((c) => !c.passed);
      const ev = { measured: 0, documented: 0, unavailable: 0 } as Record<EvalCheck['evidence'], number>;
      for (const c of result.checks) ev[c.evidence] += 1;
      const evText = (Object.entries(ev) as Array<[string, number]>)
        .filter(([, n]) => n > 0)
        .map(([k, n]) => `${k}=${n}`)
        .join(' ');
      console.log(`${pad(result.name, 30)} ${pad(String(result.checks.length), 8)} ${pad(String(suiteFailed.length), 8)} ${evText}`);
    }
    console.log('');
    console.log(
      `Total: ${all.length} checks, ${all.length - failed.length} passed, ${failed.length} failed ` +
        `(measured=${evidence.measured}, documented=${evidence.documented}, unavailable=${evidence.unavailable})`,
    );
    for (const req of minCaseRequirements) {
      if (req.actual < req.min) console.log(`WARNING: ${req.suite} has ${req.actual} checks, expected at least ${req.min}`);
    }
    if (failed.length > 0) {
      console.log('');
      console.log('Failures:');
      for (const f of failed) console.log(`  FAIL ${f.id} [${f.evidence}] — ${f.detail}`);
    }
    console.log('');
    console.log(failed.length === 0 ? 'All eval checks passed.' : 'EVAL RUN FAILED');
  }

  if (failed.length > 0) process.exitCode = 1;
}

function countSuite(results: Array<{ name: string; checks: EvalCheck[] }>, name: string): number {
  return results.find((r) => r.name === name)?.checks.length ?? 0;
}

await main();
