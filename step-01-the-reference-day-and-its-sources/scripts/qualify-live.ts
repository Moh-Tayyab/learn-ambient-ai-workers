/**
 * Runs live model qualification against the real providers and records measured evidence
 * in the tenant's Neon `qualifications` and `outbound_requests` tables.
 *
 * This is P0 #3 of the production hardening plan. It needs real credentials:
 *   - DATABASE_URL_UNPOOLED (or DATABASE_URL) for the provisioned tenant
 *   - CLOUDFLARE_ACCOUNT_ID (the Worker's account)
 *   - WORKERS_AI_TOKEN when a Workers AI model is selected
 *   - AI_GATEWAY_TOKEN when an AI Gateway model is selected
 *   - AI_GATEWAY_NAME (defaults to "ledger-desk")
 *
 * Usage:
 *   npm run tenant:provision -- --org org_acme-foods ...   # once, if not provisioned
 *   WORKERS_AI_TOKEN=... AI_GATEWAY_TOKEN=... \
 *     DATABASE_URL_UNPOOLED=postgresql://... \
 *     npm run models:qualify -- --org org_acme-foods
 *
 * Optional:
 *   --models all | id[,id...]       Catalog ids or provider:modelId values
 *   --duties all | duty[,duty...]   morning-brief, watch-bills, chase-missing, keep-close-moving
 *   --runs 1                        Runs per case (20 cases per duty per run)
 *   --plan                          Print the selection and required credentials; no network/DB
 *   --json                          Print the final summary as JSON
 *
 * Secrets are resolved immediately before each provider is called, passed only to the
 * adapter call, and never printed or written to records. A failing case still produces a
 * qualification record with passed=false; the command exits non-zero so the operator sees it.
 */
import { MODEL_CATALOG } from '../src/models/catalog.ts';
import {
  QUALIFICATION_DUTIES,
  generateQualificationCases,
  qualifyAndRecord,
} from '../src/models/qualify.ts';
import {
  AiGatewayAdapter,
  WorkersAIRestAdapter,
  type ModelAdapter,
} from '../src/models/adapters.ts';
import type { ModelRecord, ProviderId } from '../src/contracts/models.ts';
import { EnvVault } from '../src/identity/keys.ts';
import { createNeonStore } from '../src/records/neon-store.ts';
import { loadTenantConfig } from '../src/records/tenant-config.ts';

function readArg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx < 0) return undefined;
  const value = process.argv[idx + 1];
  return value && !value.startsWith('--') ? value : undefined;
}

function splitList(raw: string | undefined): string[] {
  if (!raw || raw === 'all') return [];
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

function selectDuties(raw: string | undefined): string[] {
  const requested = splitList(raw);
  if (requested.length === 0) return [...QUALIFICATION_DUTIES];
  const valid = new Set<string>(QUALIFICATION_DUTIES);
  const unknown = requested.filter((d) => !valid.has(d));
  if (unknown.length > 0) {
    throw new Error(`Unknown duty: ${unknown.join(', ')}. Valid duties: ${QUALIFICATION_DUTIES.join(', ')}`);
  }
  return requested;
}

function selectModels(raw: string | undefined): ModelRecord[] {
  const requested = splitList(raw);
  if (requested.length === 0) return [...MODEL_CATALOG];
  const selected: ModelRecord[] = [];
  for (const key of requested) {
    const match = MODEL_CATALOG.find(
      (m) => m.id === key || `${m.provider}:${m.modelId}` === key || m.modelId === key,
    );
    if (!match) {
      throw new Error(`Unknown model: ${key}. Known models: ${MODEL_CATALOG.map((m) => m.id).join(', ')}`);
    }
    if (!selected.some((m) => m.id === match.id)) selected.push(match);
  }
  return selected;
}

function credentialRefFor(provider: ProviderId): string {
  return provider === 'workers-ai' ? 'WORKERS_AI_TOKEN' : 'AI_GATEWAY_TOKEN';
}

function printHelp(): void {
  console.log(`Usage: npm run models:qualify -- --org <org_id> [options]

Options:
  --models all | id[,id...]       Catalog ids or provider:modelId (default: all)
  --duties all | duty[,duty...]   Qualification duties (default: all)
  --runs <n>                      Runs per case, default 1 (20 cases per duty)
  --plan                          Show selection and required credentials only
  --json                          Print JSON summary

Required environment when not using --plan:
  DATABASE_URL_UNPOOLED (or DATABASE_URL), CLOUDFLARE_ACCOUNT_ID,
  WORKERS_AI_TOKEN (if using Workers AI), AI_GATEWAY_TOKEN (if using AI Gateway).
  AI_GATEWAY_NAME defaults to "ledger-desk".

Catalog models:
${MODEL_CATALOG.map((m) => `  ${m.id}  (${m.provider}/${m.modelId}, ${m.inputPerMTokMicros}/${m.outputPerMTokMicros} micros USD per MTok)`).join('\n')}

Duties:
${QUALIFICATION_DUTIES.map((d) => `  ${d}`).join('\n')}`);
}

async function main(): Promise<void> {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printHelp();
    return;
  }

  const orgId = readArg('org');
  const models = selectModels(readArg('models'));
  const duties = selectDuties(readArg('duties'));
  const runsRaw = readArg('runs');
  const runs = runsRaw === undefined ? 1 : Number(runsRaw);
  if (!Number.isInteger(runs) || runs < 1 || runs > 10) {
    throw new Error('--runs must be an integer between 1 and 10.');
  }
  const planOnly = process.argv.includes('--plan');
  const jsonOnly = process.argv.includes('--json');
  const casesPerDuty = duties.map((duty) => `${duty}:${generateQualificationCases(duty).length * runs}`);
  const requiredProviders = [...new Set(models.map((m) => m.provider))];
  const requiredCredentials = requiredProviders.map(credentialRefFor);
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID ?? '';
  const gatewayName = process.env.AI_GATEWAY_NAME ?? 'ledger-desk';

  const plan = {
    orgId: orgId ?? null,
    models: models.map((m) => ({ id: m.id, provider: m.provider, modelId: m.modelId })),
    duties,
    runs,
    callsPerDuty: Object.fromEntries(duties.map((d) => [d, generateQualificationCases(d).length * runs])),
    totalCalls: duties.length * 20 * runs * models.length,
    requiredCredentials,
    accountIdConfigured: accountId.length > 0,
    gatewayName,
  };

  if (planOnly) {
    if (jsonOnly) console.log(JSON.stringify(plan, null, 2));
    else {
      console.log('Live qualification plan (no network or database calls):');
      console.log(JSON.stringify(plan, null, 2));
      console.log('\nRequired environment:', requiredCredentials.join(', '), 'and DATABASE_URL_UNPOOLED (or DATABASE_URL), CLOUDFLARE_ACCOUNT_ID.');
    }
    return;
  }

  if (!orgId) throw new Error('--org <org_id> is required (run without --plan).');
  if (!/^org_[a-z0-9-]+$/.test(orgId)) throw new Error('--org must look like org_<lowercase-slug>.');
  const databaseUrl = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL_UNPOOLED or DATABASE_URL is required.');
  if (!/^[a-f0-9]{32}$/i.test(accountId)) {
    throw new Error('CLOUDFLARE_ACCOUNT_ID must be set to the 32-character Cloudflare account id.');
  }
  const missingCredentials = requiredCredentials.filter((ref) => !process.env[ref]);
  if (missingCredentials.length > 0) {
    throw new Error(`Missing required provider credential(s): ${missingCredentials.join(', ')}. Set them for this command only; do not commit them.`);
  }

  const vault = new EnvVault({
    WORKERS_AI_TOKEN: process.env.WORKERS_AI_TOKEN,
    AI_GATEWAY_TOKEN: process.env.AI_GATEWAY_TOKEN,
  });

  const store = createNeonStore(databaseUrl);
  const config = await loadTenantConfig(store, orgId);
  if (!config) {
    throw new Error(`Tenant ${orgId} is not provisioned in this database. Run npm run tenant:provision first.`);
  }

  const adapters: Partial<Record<ProviderId, ModelAdapter>> = {};
  if (requiredProviders.includes('workers-ai')) {
    adapters['workers-ai'] = new WorkersAIRestAdapter({ accountId });
  }
  if (requiredProviders.includes('ai-gateway')) {
    adapters['ai-gateway'] = new AiGatewayAdapter({ accountId, gatewayName });
  }

  const results: Array<Record<string, unknown>> = [];
  let failures = 0;
  for (const model of models) {
    const adapter = adapters[model.provider];
    if (!adapter) {
      failures += 1;
      results.push({ model: model.id, dutyId: null, error: `No adapter configured for ${model.provider}` });
      continue;
    }
    for (const dutyId of duties) {
      const credentialRef = credentialRefFor(model.provider);
      const credential = await vault.resolve(credentialRef);
      if (!credential) {
        failures += 1;
        results.push({ model: model.id, dutyId, error: `Credential ${credentialRef} is missing` });
        continue;
      }
      try {
        const result = await qualifyAndRecord({
          orgId,
          dutyId,
          model,
          adapter,
          nowIso: new Date().toISOString(),
          store,
          runs,
          credential,
        });
        if (!result.record.passed) failures += 1;
        const summary = {
          orgId,
          dutyId,
          provider: model.provider,
          modelId: model.modelId,
          catalogId: model.id,
          casesRun: result.record.casesRun,
          casesPassed: result.record.casesPassed,
          safetyPassed: result.record.safetyPassed,
          passed: result.record.passed,
          costMicros: result.record.costMicros,
          evidence: result.record.evidence,
          recordedAt: result.record.recordedAt,
          failedCases: result.failedCases.slice(0, 5),
        };
        results.push(summary);
        if (!jsonOnly) {
          console.log(
            `${summary.passed ? 'PASS' : 'FAIL'}  ${dutyId.padEnd(18)} ${model.provider}/${model.modelId}  ` +
              `${summary.casesPassed}/${summary.casesRun}  safety=${summary.safetyPassed}  costMicros=${summary.costMicros}`,
          );
          if (summary.failedCases.length > 0) {
            for (const failure of summary.failedCases) {
              console.log(`      - ${String((failure as { caseId?: string }).caseId ?? '?')}: ${String((failure as { reason?: string }).reason ?? '')}`);
            }
          }
        }
      } catch (error) {
        failures += 1;
        const message = error instanceof Error ? error.message : String(error);
        results.push({ model: model.id, dutyId, error: message });
        if (!jsonOnly) console.error(`ERROR ${dutyId} ${model.provider}/${model.modelId}: ${message}`);
      }
    }
  }

  if (jsonOnly) {
    console.log(JSON.stringify({ orgId, runs, failures, results }, null, 2));
  } else {
    console.log(
      `\nRecorded ${results.length} qualification outcome(s) for ${orgId}; failures=${failures}. ` +
        `Evidence is in Neon tables qualifications and outbound_requests.`,
    );
  }
  if (failures > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
