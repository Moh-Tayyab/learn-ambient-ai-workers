/**
 * Runs one level-0 question on the simulated morning of 3 March 2027 and prints the full
 * trace: MCP tool calls, source links, budget and cost. Used for run.md and trace.png.
 *
 * Run with: node scripts/run-level0-demo.ts
 */
import { BUILT_FIXTURES } from '../src/sources/fixture-data.generated.ts';
import { scenarioSources } from '../src/sources/sources.ts';
import { MemoryStore } from '../src/records/store.ts';
import { WorkerEngine } from '../src/duties/engine.ts';
import { ScriptedAdapter } from '../src/models/adapters.ts';
import { SourcesMcpClient } from '../src/sources/mcp-client.ts';
import { signSourcesToken } from '../src/contracts/sources-auth.ts';
import { handleSourcesRequest, type SourcesEnv } from '../sources/src/index.ts';

const SOURCES_URL = 'https://ambient-step-02-sources.moh-tayyab.workers.dev';
const DEMO_SIGNING_SECRET = 'demo-only-step-01-sources-token';
const SOURCES_ENV: SourcesEnv = { SOURCES_AUTH_SECRET: DEMO_SIGNING_SECRET, SOURCES_PUBLIC_URL: SOURCES_URL };
const QUESTION = 'What do I owe this week, and can I cover payroll?';
const AT = '2027-03-03T07:00:00+05:00';

const toolCalls: string[] = [];

function makeTracingFetch(): typeof fetch {
  return async (input, init) => {
    const request = input instanceof Request ? input.clone() : new Request(String(input), init);
    if (request.method === 'POST') {
      const text = await request.clone().text().catch(() => '');
      try {
        const body = JSON.parse(text) as { method?: string; params?: { name?: string } } | Array<{ method?: string; params?: { name?: string } }>;
        const messages = Array.isArray(body) ? body : [body];
        for (const message of messages) {
          if (message.method === 'tools/call' && message.params?.name) toolCalls.push(message.params.name);
        }
      } catch {
        // Non-JSON requests are handled by the sources Worker itself.
      }
    }
    return handleSourcesRequest(request, SOURCES_ENV);
  };
}

async function main(): Promise<void> {
  const fixture = BUILT_FIXTURES.scenarios['reference-day']!;
  const store = new MemoryStore();
  const baseAdapters = {
    'workers-ai': new ScriptedAdapter('workers-ai'),
    'ai-gateway': new ScriptedAdapter('ai-gateway'),
  };
  const provisioner = new WorkerEngine({ store, sources: scenarioSources(fixture), adapters: baseAdapters });
  await provisioner.provision(fixture.startedAt);
  const engine = new WorkerEngine({
    store,
    sources: scenarioSources(fixture),
    adapters: {
      'workers-ai': new ScriptedAdapter('workers-ai'),
      'ai-gateway': new ScriptedAdapter('ai-gateway'),
    },
  });
  const token = await signSourcesToken(DEMO_SIGNING_SECRET, { orgId: fixture.customer.orgId });
  const client = new SourcesMcpClient({ url: SOURCES_URL, token, fetchImpl: makeTracingFetch() });
  try {
    const result = await engine.answerLevel0Question({
      question: QUESTION,
      nowIso: AT,
      sourcesReader: client,
    });
    console.log('Ledger Desk ambient worker — level-0 run trace');
    console.log(`Worker: ${SOURCES_URL.replace('-sources.', '-worker.')}`);
    console.log(`Sources MCP: ${SOURCES_URL}/mcp`);
    console.log(`Tenant (from identity, not input): ${result.orgId}`);
    console.log(`Simulated clock: ${AT}`);
    console.log(`Question: ${QUESTION}`);
    console.log(`MCP tools called: ${toolCalls.join(', ')}`);
    console.log('');
    console.log(`Status: ${result.status} (ok=${result.ok})`);
    console.log(`Answer: ${result.answer}`);
    console.log('');
    console.log('Citations:');
    for (const citation of result.citations) {
      console.log(`- ${citation.sourceId} [${citation.kind}] ${citation.link}`);
    }
    console.log('');
    console.log(`Model route: ${result.provider ?? 'none'} / ${result.modelId ?? 'none'} (deterministic ScriptedAdapter for recorded evals)`);
    console.log(`Budget: turns=${result.budget.maxTurns}, seconds=${result.budget.maxSeconds}, costCapMicros=${result.budget.maxCostMicros}`);
    console.log(`Usage: turns=${result.usage.turns}, elapsedMs=${result.usage.elapsedMs}, tokensIn=${result.usage.tokensIn}, tokensOut=${result.usage.tokensOut}, costMicros=${result.usage.costMicros}`);
    if (result.error) console.log(`Error: ${result.error}`);
  } finally {
    await client.close();
  }
}

await main();
