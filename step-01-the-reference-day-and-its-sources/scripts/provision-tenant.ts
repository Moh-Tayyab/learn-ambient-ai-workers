/**
 * Provisions a real tenant's config, principals (owner, accountant, viewer), standing
 * duties, worker identity and default provider policy into Neon Postgres using CSPRNG
 * bearer tokens. Only SHA-256 token hashes are stored in the database; plaintext tokens
 * are printed once to stdout for secure vault/operator storage.
 *
 * Safe to re-run for an existing tenant: unless --rotate-tokens is passed, existing
 * principals and their tokens are left unchanged while missing config/duties are added.
 *
 * Usage:
 *   DATABASE_URL_UNPOOLED=postgresql://... node scripts/provision-tenant.ts \
 *     --org org_acme-foods \
 *     --name "Acme Foods" \
 *     --owner-name "Owner" --owner-email "owner@acme.example.com" \
 *     [--accountant-name "Accountant" --accountant-email "accounts@acme.example.com"] \
 *     [--currency PKR] [--payroll-minor 12000000] [--bank-name "Primary Bank"] \
 *     [--delivery-mode sandbox|live --notification-webhook https://... \
 *      --action-webhook https://... --webhook-secret-ref OUTBOUND_WEBHOOK_SECRET] \
 *     [--rotate-tokens]
 */
import { randomBytes } from 'node:crypto';
import { CustomerSchema } from '../src/contracts/fixtures.ts';
import type { WorkerIdentity } from '../src/contracts/identity.ts';
import { createNeonStore } from '../src/records/neon-store.ts';
import { loadTenantConfig, saveTenantConfig } from '../src/records/tenant-config.ts';
import { buildPrincipals } from '../src/identity/auth.ts';
import { DEFAULT_SPEND_LIMITS } from '../src/identity/spend.ts';
import { ensureDuties } from '../src/duties/definitions.ts';
import { defaultPolicy } from '../src/models/routing.ts';
import { DeliveryConfigSchema, type DeliveryConfig } from '../src/contracts/delivery.ts';

function readArg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx < 0) return undefined;
  return process.argv[idx + 1];
}

const databaseUrl = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL_UNPOOLED or DATABASE_URL is required.');
  process.exit(1);
}

const orgIdArg = readArg('org');
const ownerNameArg = readArg('owner-name');
const ownerEmailArg = readArg('owner-email');
if (!orgIdArg || !ownerNameArg || !ownerEmailArg) {
  throw new Error('Required flags: --org <org_slug> --owner-name <name> --owner-email <email>');
}

const slug = orgIdArg.replace(/^org_/, '');
const customer = CustomerSchema.parse({
  orgId: orgIdArg,
  name: readArg('name') ?? slug,
  owner: {
    id: readArg('owner-id') ?? `usr_owner_${slug}`,
    name: ownerNameArg,
    email: ownerEmailArg,
  },
  accountant: {
    id: readArg('accountant-id') ?? `usr_accountant_${slug}`,
    name: readArg('accountant-name') ?? 'Bookkeeper',
    email: readArg('accountant-email') ?? `accounts@${slug}.example.com`,
  },
  currency: (readArg('currency') ?? 'PKR') as 'PKR' | 'AED' | 'USD',
  timezone: readArg('timezone') ?? 'Asia/Karachi',
  utcOffsetMinutes: Number(readArg('utc-offset-minutes') ?? '300'),
  payroll: {
    amountMinor: Number(readArg('payroll-minor') ?? '12000000'),
    dayOfMonth: Number(readArg('payroll-day') ?? '5'),
  },
  transferCutoff: { hour: 15, minute: 0 },
  quietHours: { startHour: 21, endHour: 7 },
  workHours: { startHour: 8, endHour: 18 },
  bankName: readArg('bank-name') ?? 'Primary Bank',
  workerEmail: readArg('worker-email') ?? `worker@${slug}.example.com`,
});

const store = createNeonStore(databaseUrl);
const existingPrincipals = await store.listPrincipals(customer.orgId);
const rotateTokens = process.argv.includes('--rotate-tokens');
let issuedTokens: { owner: string; accountant: string; viewer: string } | null = null;
if (existingPrincipals.length === 0 || rotateTokens) {
  issuedTokens = {
    owner: `ld_live_${randomBytes(24).toString('base64url')}`,
    accountant: `ld_live_${randomBytes(24).toString('base64url')}`,
    viewer: `ld_live_${randomBytes(24).toString('base64url')}`,
  };
  const principals = await buildPrincipals(customer, issuedTokens);
  for (const principal of principals) {
    await store.putPrincipal(principal);
  }
}
const nowIso = new Date().toISOString();
const slugForWorker = customer.orgId.replace(/^org_/, '');
if (rotateTokens) {
  const revokedSessions = await store.revokeSessionsForOrg(customer.orgId, nowIso);
  if (revokedSessions > 0) console.log(`Revoked ${revokedSessions} browser session(s) because tokens were rotated.`);
}

const deliveryModeArg = readArg('delivery-mode');
const notificationWebhook = readArg('notification-webhook');
const actionWebhook = readArg('action-webhook');
const webhookSecretRef = readArg('webhook-secret-ref');
let delivery: DeliveryConfig | undefined;
if (deliveryModeArg || notificationWebhook || actionWebhook || webhookSecretRef) {
  const mode = deliveryModeArg ?? 'live';
  if (mode !== 'sandbox' && mode !== 'live') throw new Error('--delivery-mode must be sandbox or live.');
  if (mode === 'live' && (!notificationWebhook || !actionWebhook)) {
    throw new Error('Live delivery requires both --notification-webhook and --action-webhook HTTPS URLs.');
  }
  delivery = DeliveryConfigSchema.parse({
    mode,
    ...(notificationWebhook ? { notificationWebhookUrl: notificationWebhook } : {}),
    ...(actionWebhook ? { actionWebhookUrl: actionWebhook } : {}),
    ...(webhookSecretRef ? { secretRef: webhookSecretRef } : {}),
  });
}

await saveTenantConfig(store, customer, nowIso, delivery);
await ensureDuties(store, customer, nowIso);

if (!(await store.get('worker_identities', customer.orgId, customer.orgId))) {
  const workerIdentity: WorkerIdentity = {
    orgId: customer.orgId,
    principalId: `usr_worker_${slugForWorker}`,
    email: customer.workerEmail,
    displayName: `${customer.name} Bookkeeping Worker`,
    accountablePersonId: customer.owner.id,
    signature: `Kind regards,\n${customer.name} Bookkeeping Worker\non behalf of ${customer.name} - run by Ledger Desk\nFor a person, contact ${customer.accountant.name} <${customer.accountant.email}>`,
    keyRefs: [
      { service: 'workers-ai', vaultRef: 'WORKERS_AI_TOKEN' },
      { service: 'ai-gateway', vaultRef: 'AI_GATEWAY_TOKEN' },
    ],
    spendLimits: DEFAULT_SPEND_LIMITS,
    createdAt: nowIso,
  };
  await store.put('worker_identities', customer.orgId, customer.orgId, workerIdentity);
}
if (!(await store.get('provider_policies', customer.orgId, customer.orgId))) {
  await store.put('provider_policies', customer.orgId, customer.orgId, defaultPolicy(customer.orgId, nowIso));
}

const savedConfig = await loadTenantConfig(store, customer.orgId);
console.log(`Provisioned ${customer.orgId} (config + standing duties + worker identity + provider policy; delivery mode: ${savedConfig?.delivery?.mode ?? 'sandbox'}).`);
if (issuedTokens) {
  console.log('Store these bearer tokens securely — only SHA-256 hashes were saved to Neon:');
  console.log(`  owner:      ${issuedTokens.owner}`);
  console.log(`  accountant: ${issuedTokens.accountant}`);
  console.log(`  viewer:     ${issuedTokens.viewer}`);
} else {
  console.log(`Existing principals (${existingPrincipals.length}) kept; bearer tokens unchanged. Pass --rotate-tokens to rotate them.`);
}
