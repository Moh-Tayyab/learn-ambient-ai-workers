import { describe, expect, it } from 'vitest';
import worker, { type WorkerEnv } from '../src/worker.ts';
import { MemoryStore } from '../src/records/store.ts';
import { saveTenantConfig } from '../src/records/tenant-config.ts';
import { CustomerSchema } from '../src/contracts/fixtures.ts';
import {
  buildPrincipals,
  checkLoginRateLimit,
  clearLoginPair,
  DEFAULT_LOGIN_RATE_LIMIT,
  demoTokensForOrg,
  loginRateLimitKeys,
  recordLoginFailure,
} from '../src/identity/auth.ts';
import { ensureDuties } from '../src/duties/definitions.ts';

const ctx = {} as ExecutionContext;

function realCustomer(orgId: string) {
  const slug = orgId.replace(/^org_/, '');
  return CustomerSchema.parse({
    orgId,
    name: 'Rate Limit Foods',
    owner: { id: `usr_owner_${slug}`, name: 'Ayesha Khan', email: `owner@${slug}.example.com` },
    accountant: { id: `usr_accountant_${slug}`, name: 'Bilal Ahmed', email: `accounts@${slug}.example.com` },
    currency: 'PKR',
    timezone: 'Asia/Karachi',
    utcOffsetMinutes: 300,
    payroll: { amountMinor: 12_000_000, dayOfMonth: 5 },
    transferCutoff: { hour: 15, minute: 0 },
    quietHours: { startHour: 21, endHour: 7 },
    workHours: { startHour: 8, endHour: 18 },
    bankName: 'Primary Bank',
    workerEmail: `worker@${slug}.example.com`,
  });
}

async function seedTenant(store: MemoryStore) {
  const customer = realCustomer('org_rate-limit');
  const tokens = demoTokensForOrg(customer.orgId);
  const nowIso = '2027-03-03T07:00:00+05:00';
  await saveTenantConfig(store, customer, nowIso);
  await ensureDuties(store, customer, nowIso);
  for (const principal of await buildPrincipals(customer, tokens)) await store.putPrincipal(principal);
  return { customer, tokens };
}

describe('login rate limiting', () => {
  it('locks an IP+email pair after the configured failures, stores only keyed hashes, and resets after the window', async () => {
    const store = new MemoryStore();
    const ip = '203.0.113.10';
    const email = 'owner@rate-limit.example.com';
    const startMs = Date.parse('2027-03-03T07:00:00.000Z');

    for (let i = 0; i < DEFAULT_LOGIN_RATE_LIMIT.maxFailuresPerPair; i++) {
      const nowIso = new Date(startMs + i * 1000).toISOString();
      const check = await checkLoginRateLimit(store, ip, email, nowIso);
      expect(check.allowed).toBe(true);
      await recordLoginFailure(store, check, nowIso);
    }

    const blocked = await checkLoginRateLimit(store, ip, email, new Date(startMs + 10_000).toISOString());
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    const keys = await loginRateLimitKeys(ip, email);
    const stored = await store.getLoginAttempt(keys.pairKey);
    expect(stored?.attempts).toBe(DEFAULT_LOGIN_RATE_LIMIT.maxFailuresPerPair);
    expect(stored?.lockedUntil).toBeTruthy();
    expect(JSON.stringify(stored)).not.toContain(ip);
    expect(JSON.stringify(stored)).not.toContain(email);
    expect(keys.pairKey).toMatch(/^pair:[a-f0-9]{64}$/);
    expect(keys.ipKey).toMatch(/^ip:[a-f0-9]{64}$/);

    const afterWindow = new Date(startMs + DEFAULT_LOGIN_RATE_LIMIT.lockMs + 10_000).toISOString();
    const allowedAgain = await checkLoginRateLimit(store, ip, email, afterWindow);
    expect(allowedAgain.allowed).toBe(true);
    if (allowedAgain.allowed) await recordLoginFailure(store, allowedAgain, afterWindow);
    expect((await store.getLoginAttempt(keys.pairKey))?.attempts).toBe(1);
  });

  it('clears the pair counter on success while keeping the IP bucket', async () => {
    const store = new MemoryStore();
    const ip = '203.0.113.11';
    const email = 'owner@rate-limit.example.com';
    const keys = await loginRateLimitKeys(ip, email);
    const nowIso = '2027-03-03T07:00:00.000Z';
    for (let i = 0; i < 4; i++) {
      const check = await checkLoginRateLimit(store, ip, email, nowIso);
      if (check.allowed) await recordLoginFailure(store, check, nowIso);
    }
    expect((await store.getLoginAttempt(keys.pairKey))?.attempts).toBe(4);
    expect((await store.getLoginAttempt(keys.ipKey))?.attempts).toBe(4);

    await clearLoginPair(store, keys.pairKey);
    expect(await store.getLoginAttempt(keys.pairKey)).toBeNull();
    expect((await store.getLoginAttempt(keys.ipKey))?.attempts).toBe(4);
  });

  it('throttles one IP across many different emails', async () => {
    const store = new MemoryStore();
    const ip = '203.0.113.12';
    const nowIso = '2027-03-03T07:00:00.000Z';
    for (let i = 0; i < DEFAULT_LOGIN_RATE_LIMIT.maxFailuresPerIp; i++) {
      const check = await checkLoginRateLimit(store, ip, `user${i}@rate-limit.example.com`, nowIso);
      expect(check.allowed).toBe(true);
      await recordLoginFailure(store, check, nowIso);
    }
    const blocked = await checkLoginRateLimit(store, ip, 'another@rate-limit.example.com', nowIso);
    expect(blocked.allowed).toBe(false);
  });

  it('returns 429 with Retry-After from /login after repeated failures, while another IP can still sign in', async () => {
    const store = new MemoryStore();
    const testEnv = { STORE: store } as WorkerEnv;
    const { customer, tokens } = await seedTenant(store);
    const ip = '203.0.113.20';

    const attempt = (password: string, fromIp: string, acceptJson = false) =>
      worker.fetch(
        new Request('http://worker.test/login', {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'cf-connecting-ip': fromIp,
            ...(acceptJson ? { accept: 'application/json' } : {}),
          },
          body: new URLSearchParams({ email: customer.owner.email, token: password }).toString(),
        }),
        testEnv,
        ctx,
      );

    for (let i = 0; i < DEFAULT_LOGIN_RATE_LIMIT.maxFailuresPerPair; i++) {
      const response = await attempt('wrong-token', ip);
      expect(response.status).toBe(401);
    }

    const limited = await attempt(tokens.owner, ip, true);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await limited.json()).toMatchObject({ error: 'rate_limited' });

    // A different client IP is not locked out by this pair's failures.
    const otherIp = await attempt(tokens.owner, '203.0.113.21');
    expect(otherIp.status).toBe(303);
  });
});
