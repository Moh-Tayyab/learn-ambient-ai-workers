import { describe, expect, it, vi } from 'vitest';
import worker, { TenantCoordinator, type InboundQueueMessage, type WorkerEnv } from '../src/worker.ts';
import { MemoryStore } from '../src/records/store.ts';
import { saveTenantConfig } from '../src/records/tenant-config.ts';
import { CustomerSchema } from '../src/contracts/fixtures.ts';
import { authenticateSession, buildPrincipals, createSession, demoTokensForOrg, hashToken } from '../src/identity/auth.ts';
import { ensureDuties } from '../src/duties/definitions.ts';
import { ProvisionedSources } from '../src/sources/sources.ts';
import { WorkerEngine } from '../src/duties/engine.ts';
import { ScriptedAdapter } from '../src/models/adapters.ts';
import { createHmac } from 'node:crypto';
import type { HttpTransport, HttpTransportResponse } from '../src/delivery/transport.ts';
import type { DeliveryAttempt } from '../src/contracts/delivery.ts';

const ctx = {} as ExecutionContext;
const env = {} as WorkerEnv;
const realNow = '2027-03-03T07:00:00+05:00';

function realCustomer(orgId: string, name: string) {
  const slug = orgId.replace(/^org_/, '');
  return CustomerSchema.parse({
    orgId,
    name,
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

async function seedRealTenant(store: MemoryStore, orgId = 'org_acme-foods', name = 'Acme Foods') {
  const customer = realCustomer(orgId, name);
  const tokens = demoTokensForOrg(orgId);
  await saveTenantConfig(store, customer, realNow);
  await ensureDuties(store, customer, realNow);
  for (const principal of await buildPrincipals(customer, tokens)) await store.putPrincipal(principal);
  return { customer, tokens };
}

async function provisionRealTenant(store: MemoryStore, orgId = 'org_acme-foods', name = 'Acme Foods') {
  const customer = realCustomer(orgId, name);
  const engine = new WorkerEngine({
    store,
    sources: new ProvisionedSources(customer, realNow),
    adapters: {
      'workers-ai': new ScriptedAdapter('workers-ai'),
      'ai-gateway': new ScriptedAdapter('ai-gateway'),
    },
  });
  const provisioned = await engine.provision(realNow);
  return { customer, tokens: provisioned.tokens, principals: provisioned.principals };
}

function ownerAuth(tokens: { owner: string }): Record<string, string> {
  return { authorization: `Bearer ${tokens.owner}`, 'content-type': 'application/json' };
}

describe('worker HTTP surface (local store)', () => {
  it('serves /healthz without credentials', async () => {
    const response = await worker.fetch(new Request('http://worker.test/healthz'), env, ctx);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, service: 'ambient-step-02-worker' });
  });

  it('serves the sign-in page at /', async () => {
    const response = await worker.fetch(new Request('http://worker.test/'), env, ctx);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html.toLowerCase()).toContain('sign in');
    expect(html).not.toContain('Dr. Haroon');
  });

  it('rejects inbox and API requests without a valid bearer token', async () => {
    const inbox = await worker.fetch(new Request('http://worker.test/inbox'), env, ctx);
    expect(inbox.status).toBe(401);
    expect(await inbox.text()).toContain('401');

    const api = await worker.fetch(new Request('http://worker.test/api/inbox'), env, ctx);
    expect(api.status).toBe(401);
    expect(await api.json()).toEqual({ error: 'unauthorized' });

    const badToken = await worker.fetch(new Request('http://worker.test/api/tasks/any', { headers: { authorization: 'Bearer not-a-real-token' } }), env, ctx);
    expect(badToken.status).toBe(401);

    const action = await worker.fetch(
      new Request('http://worker.test/inbox/action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'approve_option', taskId: 'task_x', optionId: 'keep:2027-03-05' }),
      }),
      env,
      ctx,
    );
    expect(action.status).toBe(401);
  });

  it('serves a real provisioned tenant that is not in any bundled fixture and processes its schedule event', async () => {
    const store = new MemoryStore();
    const testEnv = { STORE: store } as WorkerEnv;
    const { customer, tokens } = await provisionRealTenant(store, 'org_acme-foods', 'Acme Foods');

    // A schema-valid, provisioned org that is absent from all fixture scenarios now has an engine.
    const inboxBefore = await worker.fetch(
      new Request('http://worker.test/api/inbox?at=2027-03-03T07:05:00%2B05:00', { headers: ownerAuth(tokens) }),
      testEnv,
      ctx,
    );
    expect(inboxBefore.status).toBe(200);
    const modelBefore = (await inboxBefore.json()) as { orgId: string; briefs: unknown[]; tasks: unknown[]; calendar: unknown[] };
    expect(modelBefore.orgId).toBe(customer.orgId);
    expect(modelBefore.briefs).toHaveLength(0);
    expect(modelBefore.tasks).toHaveLength(0);
    expect(modelBefore.calendar).toEqual([]);

    const eventResponse = await worker.fetch(
      new Request('http://worker.test/api/events', {
        method: 'POST',
        headers: ownerAuth(tokens),
        body: JSON.stringify({
          kind: 'schedule',
          sourceId: 'sched_morning_brief_20270303',
          at: '2027-03-03T07:30:00+05:00',
        }),
      }),
      testEnv,
      ctx,
    );
    expect(eventResponse.status).toBe(202);
    expect(await eventResponse.json()).toMatchObject({ ok: true, queued: false, orgId: 'org_acme-foods' });

    const briefs = await store.list<{ id: string; body: string; orgId: string }>('briefs', customer.orgId);
    expect(briefs).toHaveLength(1);
    expect(briefs[0]!.id).toBe('brief:2027-03-03');
    expect(briefs[0]!.body).toContain('Good morning Ayesha');
    expect(briefs[0]!.body).toContain('balance is unavailable');
    expect(briefs[0]!.body).not.toContain('Sunrise Bakery');
    expect(briefs[0]!.body).not.toContain('210,000');

    const inboxAfter = await worker.fetch(
      new Request('http://worker.test/api/inbox?at=2027-03-03T07:35:00%2B05:00', { headers: ownerAuth(tokens) }),
      testEnv,
      ctx,
    );
    expect(inboxAfter.status).toBe(200);
    expect(((await inboxAfter.json()) as { briefs: unknown[] }).briefs).toHaveLength(1);
  });

  it('cron enumerates provisioned tenants from the store and only fires the morning brief at its local schedule time', async () => {
    const store = new MemoryStore();
    const testEnv = { STORE: store } as WorkerEnv;
    const { tokens } = await seedRealTenant(store, 'org_northwind-traders', 'Northwind Traders');

    // 06:00 local is before the duty's 07:30 schedule: nothing is emitted or created.
    await worker.scheduled({ scheduledTime: Date.parse('2027-03-03T06:00:00+05:00') } as ScheduledController, testEnv, ctx);
    expect(await store.list('briefs', 'org_northwind-traders')).toHaveLength(0);

    // 07:30 local fires once for this provisioned tenant without any fixture entry.
    await worker.scheduled({ scheduledTime: Date.parse('2027-03-03T07:30:00+05:00') } as ScheduledController, testEnv, ctx);
    const briefs = await store.list<{ id: string; body: string }>('briefs', 'org_northwind-traders');
    expect(briefs).toHaveLength(1);
    expect(briefs[0]!.body).toContain('Good morning Ayesha');
    expect(briefs[0]!.body).toContain('balance is unavailable');
    expect(briefs[0]!.body).not.toContain('Sunrise Bakery');

    // A later tick the same day does not emit a second brief (event key already exists).
    await worker.scheduled({ scheduledTime: Date.parse('2027-03-03T07:45:00+05:00') } as ScheduledController, testEnv, ctx);
    expect(await store.list('briefs', 'org_northwind-traders')).toHaveLength(1);

    // The provisioned tenant's owner can read the brief in its role-filtered inbox.
    const inbox = await worker.fetch(
      new Request('http://worker.test/api/inbox?at=2027-03-03T08:00:00%2B05:00', { headers: ownerAuth(tokens) }),
      testEnv,
      ctx,
    );
    expect(inbox.status).toBe(200);
    expect(((await inbox.json()) as { briefs: unknown[] }).briefs).toHaveLength(1);
  });

  it('routes inbound dispatch through the tenant Durable Object when the binding exists', async () => {
    const store = new MemoryStore();
    const { tokens } = await seedRealTenant(store);
    let requestedName = '';
    let delivered: unknown = null;
    const namespace = {
      idFromName(name: string) {
        requestedName = name;
        return { name };
      },
      get() {
        return {
          async fetch(_url: string | URL | Request, init?: RequestInit) {
            delivered = JSON.parse(String(init?.body));
            return Response.json({
              ok: true,
              result: {
                at: '2027-03-03T07:30:00+05:00',
                kind: 'schedule',
                sourceId: 'sched_morning_brief_20270303',
                dutyId: 'morning-brief',
                outcome: 'processed',
              },
            });
          },
        };
      },
    } as unknown as DurableObjectNamespace;
    const testEnv = { STORE: store, TENANT_COORDINATOR: namespace } as WorkerEnv;

    const response = await worker.fetch(
      new Request('http://worker.test/api/events', {
        method: 'POST',
        headers: ownerAuth(tokens),
        body: JSON.stringify({
          kind: 'schedule',
          sourceId: 'sched_morning_brief_20270303',
          at: '2027-03-03T07:30:00+05:00',
        }),
      }),
      testEnv,
      ctx,
    );
    expect(response.status).toBe(202);
    expect(requestedName).toBe('org_acme-foods');
    expect(delivered).toMatchObject({ orgId: 'org_acme-foods', kind: 'schedule', sourceId: 'sched_morning_brief_20270303' });
    // The stub handled execution, so the worker itself did not write a brief.
    expect(await store.list('briefs', 'org_acme-foods')).toHaveLength(0);
  });

  it('TenantCoordinator serialises execution of a real tenant event inside the Durable Object', async () => {
    const store = new MemoryStore();
    await seedRealTenant(store, 'org_harbor-mills', 'Harbor Mills');
    const testEnv = { STORE: store } as WorkerEnv;
    const state = {
      storage: {
        put: async () => undefined,
        delete: async () => undefined,
      },
    } as unknown as DurableObjectState;
    const coordinator = new TenantCoordinator(state, testEnv);
    const message = {
      orgId: 'org_harbor-mills',
      kind: 'schedule',
      sourceId: 'sched_morning_brief_20270303',
      at: '2027-03-03T07:30:00+05:00',
    };

    // Concurrent deliveries for the same tenant run through the object's single chain;
    // the first creates the brief and the second is deduped.
    const responses = await Promise.all([
      coordinator.fetch(new Request('https://tenant-coordinator/inbound', { method: 'POST', body: JSON.stringify(message) })),
      coordinator.fetch(new Request('https://tenant-coordinator/inbound', { method: 'POST', body: JSON.stringify(message) })),
    ]);
    const bodies = (await Promise.all(responses.map((r) => r.json()))) as Array<{ ok: boolean; result?: { outcome: string } }>;
    expect(responses.every((r) => r.status === 200)).toBe(true);
    expect(bodies.every((b) => b.ok)).toBe(true);
    expect(bodies.map((b) => b.result?.outcome).sort()).toEqual(['duplicate', 'processed']);
    expect(await store.list('briefs', 'org_harbor-mills')).toHaveLength(1);

    const bad = await coordinator.fetch(new Request('https://tenant-coordinator/inbound', { method: 'POST', body: '{}' }));
    expect(bad.status).toBe(400);
    const wrongMethod = await coordinator.fetch(new Request('https://tenant-coordinator/inbound', { method: 'GET' }));
    expect(wrongMethod.status).toBe(405);
  });
});

interface RecordedPost {
  url: string;
  body: string;
  headers: Record<string, string>;
}

function fakeTransport(handler: (post: RecordedPost, index: number) => HttpTransportResponse | Promise<HttpTransportResponse>): {
  transport: HttpTransport;
  posts: RecordedPost[];
} {
  const posts: RecordedPost[] = [];
  const transport: HttpTransport = {
    async post(url, body, headers) {
      const post = { url, body, headers };
      posts.push(post);
      return handler(post, posts.length - 1);
    },
  };
  return { transport, posts };
}

function realConnectorPayloads(customer: ReturnType<typeof realCustomer>) {
  const to = [{ name: customer.owner.name, email: customer.workerEmail }];
  return {
    invoice: {
      sourceId: 'doc_real_invoice_inv_1001',
      title: 'Invoice INV-1001 — Supplier One',
      kind: 'invoice' as const,
      arrivedAt: '2027-03-01T09:00:00+05:00',
      body: '# Invoice INV-1001\n\nSupplier: Supplier One\nAmount: PKR 84,000.00\nDue date: 2027-03-05',
      amountMinor: 8_400_000,
      currency: 'PKR' as const,
      dueDate: '2027-03-05',
      invoiceNumber: 'INV-1001',
      supplierId: 'supplier_one',
      supplierName: 'Supplier One',
      metadata: { supplierEmail: 'billing@supplier.example.com' },
    },
    paymentRun: {
      sourceId: 'doc_real_payment_run_20270305',
      title: 'Approved payment run — Friday 5 March 2027',
      kind: 'payment_run' as const,
      arrivedAt: '2027-03-01T10:00:00+05:00',
      body: 'payment_run_id,run_date,status,approved_by,approved_at\nPR-2027-03-05,2027-03-05,approved,Ayesha Khan,2027-03-01T09:50:00+05:00\ninvoice_number,supplier_id,amount_minor,currency,due_date\nINV-1001,supplier_one,8400000,PKR,2027-03-05',
      metadata: {
        runId: 'PR-2027-03-05',
        runDate: '2027-03-05',
        status: 'approved',
        approvedBy: 'Ayesha Khan',
        approvedAt: '2027-03-01T09:50:00+05:00',
      },
    },
    forecast: {
      sourceId: 'doc_real_cash_forecast',
      title: 'Cash forecast — prepared 1 March 2027',
      kind: 'cash_forecast' as const,
      arrivedAt: '2027-03-01T09:00:00+05:00',
      body: '# Cash forecast — Acme Foods\n\nExpected inflows:\n2027-03-08 | Card settlements (weekend) | PKR 95,000 | expected\n\nExpected outflows:\n2027-03-05 | Payroll | PKR 120,000 | confirmed\n2027-03-05 | Approved payment run INV-1001 | PKR 84,000 | approved',
      metadata: { preparedAt: '2027-03-03T06:30:00+05:00' },
    },
    bank: {
      sourceId: 'bank_real_open_20270303',
      arrivedAt: '2027-03-03T06:50:00+05:00',
      postedAt: '2027-03-03T07:00:00+05:00',
      description: 'Opening balance',
      amountMinor: 0,
      currency: 'PKR' as const,
      balanceAfterMinor: 21_000_000,
    },
    calendar: {
      sourceId: 'cal_real_stock_count',
      title: 'Stock count',
      start: '2027-03-04T10:00:00+05:00',
      end: '2027-03-04T11:00:00+05:00',
      timezone: 'Asia/Karachi',
      private: false,
      description: 'Warehouse count',
      arrivedAt: '2027-03-02T09:00:00+05:00',
    },
    mail: {
      sourceId: 'mail_real_demand_20270303',
      messageId: 'real-demand-inv-1001@supplier.example.com',
      from: { name: 'Supplier Contact', email: 'billing@supplier.example.com' },
      to,
      subject: 'Change to payment terms for invoice INV-1001',
      date: '2027-03-03T08:00:00+05:00',
      body: 'Dear Acme Foods team,\n\nInvoice INV-1001 (PKR 84,000) must be paid by Thursday 4 March 2027. If payment is not received by then, the next delivery will be cash on delivery.\n\nKind regards,\nSupplier Contact',
      attachments: [],
      tags: [],
    },
  };
}

async function postInboundEvent(
  testEnv: WorkerEnv,
  tokens: { owner: string },
  event: { kind: string; sourceId: string; at: string; payload?: unknown },
): Promise<Response> {
  return worker.fetch(
    new Request('http://worker.test/api/events', {
      method: 'POST',
      headers: ownerAuth(tokens),
      body: JSON.stringify(event),
    }),
    testEnv,
    ctx,
  );
}

describe('real connectors and outbound delivery', () => {
  it('ingests real source payloads, builds a brief/task from them, and delivers notifications and approved actions live', async () => {
    const store = new MemoryStore();
    const customer = realCustomer('org_acme-foods', 'Acme Foods');
    const engine = new WorkerEngine({
      store,
      sources: new ProvisionedSources(customer, realNow),
      adapters: {
        'workers-ai': new ScriptedAdapter('workers-ai'),
        'ai-gateway': new ScriptedAdapter('ai-gateway'),
      },
    });
    const provisioned = await engine.provision(realNow);
    await saveTenantConfig(store, customer, realNow, {
      mode: 'live',
      notificationWebhookUrl: 'https://hooks.example.test/notify',
      actionWebhookUrl: 'https://hooks.example.test/actions',
      secretRef: 'OUTBOUND_WEBHOOK_SECRET',
    });
    const secret = 'test-outbound-webhook-secret';
    const fake = fakeTransport((post) => {
      if (post.url.endsWith('/notify')) return { status: 200, bodyText: '{"ok":true}' };
      return { status: 200, bodyText: '{"messageId":"ext-msg-1","paymentId":"ext-pay-1","remainingInvoiceNumbers":[]}' };
    });
    const testEnv = {
      STORE: store,
      OUTBOUND_WEBHOOK_SECRET: secret,
      DELIVERY_TRANSPORT: fake.transport,
    } as WorkerEnv;
    const tokens = provisioned.tokens;
    const payloads = realConnectorPayloads(customer);

    // Connector payloads for documents, bank, calendar and mail are stored per tenant.
    for (const [kind, payload] of [
      ['document', payloads.invoice],
      ['document', payloads.paymentRun],
      ['document', payloads.forecast],
      ['bank', payloads.bank],
      ['calendar', payloads.calendar],
    ] as const) {
      const response = await postInboundEvent(testEnv, tokens, {
        kind,
        sourceId: payload.sourceId,
        at: payload.arrivedAt,
        payload,
      });
      expect(response.status).toBe(202);
    }
    expect(await store.list('source_documents', customer.orgId)).toHaveLength(3);
    expect(await store.list('source_bank_rows', customer.orgId)).toHaveLength(1);
    expect(await store.list('source_calendar', customer.orgId)).toHaveLength(1);

    // The scheduled brief reads the ingested bank row and public calendar, not fixture data.
    const scheduleResponse = await postInboundEvent(testEnv, tokens, {
      kind: 'schedule',
      sourceId: 'sched_morning_brief_20270303',
      at: '2027-03-03T07:30:00+05:00',
    });
    expect(scheduleResponse.status).toBe(202);
    const briefs = await store.list<{ body: string }>('briefs', customer.orgId);
    expect(briefs).toHaveLength(1);
    expect(briefs[0]!.body).toContain('210,000');
    expect(briefs[0]!.body).toContain('Stock count');
    expect(briefs[0]!.body).not.toContain('unavailable');

    // A real supplier mail creates a task and delivers a signed notification webhook.
    const mailResponse = await postInboundEvent(testEnv, tokens, {
      kind: 'mail',
      sourceId: payloads.mail.sourceId,
      at: payloads.mail.date,
      payload: payloads.mail,
    });
    expect(mailResponse.status).toBe(202);
    const tasks = await store.list<{ id: string }>('tasks', customer.orgId);
    expect(tasks).toHaveLength(1);
    const notifications = await store.list<{ id: string; headline: string; body: string }>('notifications', customer.orgId);
    expect(notifications).toHaveLength(1);

    const notificationPosts = fake.posts.filter((p) => p.url === 'https://hooks.example.test/notify');
    expect(notificationPosts).toHaveLength(1);
    const notificationPost = notificationPosts[0]!;
    expect(notificationPost.headers['x-ledgerdesk-idempotency-key']).toBe(notifications[0]!.id);
    const expectedNotificationSig = createHmac('sha256', secret)
      .update(`${notificationPost.headers['x-ledgerdesk-timestamp']}.${notificationPost.body}`)
      .digest('hex');
    expect(notificationPost.headers['x-ledgerdesk-signature']).toBe(`sha256=${expectedNotificationSig}`);
    const deliveredNotification = await store.get<DeliveryAttempt>('delivery_attempts', customer.orgId, `notification:${notifications[0]!.id}`);
    expect(deliveredNotification?.status).toBe('delivered');

    // Owner inbox shows the real calendar entry; approving an option goes to the action webhook.
    const inboxResponse = await worker.fetch(
      new Request('http://worker.test/api/inbox?at=2027-03-03T08:05:00%2B05:00', { headers: ownerAuth(tokens) }),
      testEnv,
      ctx,
    );
    expect(inboxResponse.status).toBe(200);
    const inbox = (await inboxResponse.json()) as {
      tasks: Array<{ id: string; options: Array<{ id: string }> }>;
      calendar: Array<{ title: string }>;
    };
    expect(inbox.calendar.map((c) => c.title)).toContain('Stock count');
    const optionId = inbox.tasks[0]!.options[0]!.id;

    const approveResponse = await worker.fetch(
      new Request('http://worker.test/inbox/action', {
        method: 'POST',
        headers: { ...ownerAuth(tokens), accept: 'application/json' },
        body: JSON.stringify({ type: 'approve_option', taskId: tasks[0]!.id, optionId }),
      }),
      testEnv,
      ctx,
    );
    expect(approveResponse.status).toBe(200);
    const approveBody = (await approveResponse.json()) as { ok: boolean; actionKey?: string; receiptId?: string };
    expect(approveBody.ok).toBe(true);
    expect(approveBody.actionKey).toBeTruthy();

    const actionPosts = fake.posts.filter((p) => p.url === 'https://hooks.example.test/actions');
    expect(actionPosts).toHaveLength(1);
    const actionPost = actionPosts[0]!;
    expect(actionPost.headers['x-ledgerdesk-idempotency-key']).toBe(approveBody.actionKey);
    const expectedActionSig = createHmac('sha256', secret)
      .update(`${actionPost.headers['x-ledgerdesk-timestamp']}.${actionPost.body}`)
      .digest('hex');
    expect(actionPost.headers['x-ledgerdesk-signature']).toBe(`sha256=${expectedActionSig}`);
    const actionPayload = JSON.parse(actionPost.body) as { type: string; action: string; orgId: string };
    expect(actionPayload.type).toBe('action');
    expect(actionPayload.orgId).toBe(customer.orgId);
    expect(['send_reply', 'pay_invoice', 'change_payment_run']).toContain(actionPayload.action);

    const receipt = await store.get<{ result: { simulated: boolean; status?: string } }>('receipts', customer.orgId, approveBody.receiptId!);
    expect(receipt?.result.simulated).toBe(false);
    expect(await store.list('sandbox_messages', customer.orgId)).toHaveLength(0);
    expect(await store.list('sandbox_payments', customer.orgId)).toHaveLength(0);
    expect(await store.list('sandbox_payment_runs', customer.orgId)).toHaveLength(0);
  });

  it('rejects malformed or mismatched connector payloads and retries failed notifications with the same key', async () => {
    const store = new MemoryStore();
    const customer = realCustomer('org_acme-foods', 'Acme Foods');
    const engine = new WorkerEngine({
      store,
      sources: new ProvisionedSources(customer, realNow),
      adapters: {
        'workers-ai': new ScriptedAdapter('workers-ai'),
        'ai-gateway': new ScriptedAdapter('ai-gateway'),
      },
    });
    const provisioned = await engine.provision(realNow);
    await saveTenantConfig(store, customer, realNow, {
      mode: 'live',
      notificationWebhookUrl: 'https://hooks.example.test/notify',
      actionWebhookUrl: 'https://hooks.example.test/actions',
      secretRef: 'OUTBOUND_WEBHOOK_SECRET',
    });

    let failFirst = true;
    const fake = fakeTransport((post) => {
      if (post.url.endsWith('/notify') && failFirst) {
        failFirst = false;
        return { status: 500, bodyText: 'down' };
      }
      return { status: 200, bodyText: '{"ok":true}' };
    });
    const testEnv = {
      STORE: store,
      OUTBOUND_WEBHOOK_SECRET: 'retry-secret',
      DELIVERY_TRANSPORT: fake.transport,
    } as WorkerEnv;
    const tokens = provisioned.tokens;
    const payloads = realConnectorPayloads(customer);

    const missingPayload = await postInboundEvent(testEnv, tokens, {
      kind: 'mail',
      sourceId: 'mail_missing_payload',
      at: payloads.mail.date,
    });
    expect(missingPayload.status).toBe(400);
    expect(await missingPayload.json()).toMatchObject({ error: 'invalid_payload' });

    const mismatched = await postInboundEvent(testEnv, tokens, {
      kind: 'bank',
      sourceId: 'bank_other_id',
      at: payloads.bank.arrivedAt,
      payload: payloads.bank,
    });
    expect(mismatched.status).toBe(400);
    expect(await mismatched.json()).toMatchObject({ error: 'invalid_payload' });

    const scheduleWithPayload = await postInboundEvent(testEnv, tokens, {
      kind: 'schedule',
      sourceId: 'sched_morning_brief_20270303',
      at: '2027-03-03T07:30:00+05:00',
      payload: payloads.bank,
    });
    expect(scheduleWithPayload.status).toBe(400);

    for (const [kind, payload] of [
      ['document', payloads.invoice],
      ['document', payloads.paymentRun],
      ['document', payloads.forecast],
      ['bank', payloads.bank],
      ['mail', payloads.mail],
    ] as const) {
      const response = await postInboundEvent(testEnv, tokens, {
        kind,
        sourceId: payload.sourceId,
        at: 'arrivedAt' in payload ? payload.arrivedAt : payload.date,
        payload,
      });
      expect(response.status).toBe(202);
    }

    const notifications = await store.list<{ id: string }>('notifications', customer.orgId);
    expect(notifications).toHaveLength(1);
    const failed = await store.get<DeliveryAttempt>('delivery_attempts', customer.orgId, `notification:${notifications[0]!.id}`);
    expect(failed?.status).toBe('failed');
    expect(failed?.attempts).toBe(1);

    // The next cron tick retries the failed notification with the same idempotency key.
    await worker.scheduled({ scheduledTime: Date.parse('2027-03-03T08:15:00+05:00') } as ScheduledController, testEnv, ctx);
    const delivered = await store.get<DeliveryAttempt>('delivery_attempts', customer.orgId, `notification:${notifications[0]!.id}`);
    expect(delivered?.status).toBe('delivered');
    expect(delivered?.attempts).toBe(2);
    const notificationPosts = fake.posts.filter((p) => p.url === 'https://hooks.example.test/notify');
    expect(notificationPosts).toHaveLength(2);
    expect(notificationPosts[0]!.headers['x-ledgerdesk-idempotency-key']).toBe(notifications[0]!.id);
    expect(notificationPosts[1]!.headers['x-ledgerdesk-idempotency-key']).toBe(notifications[0]!.id);
  });
});


describe('browser sessions and strong authentication', () => {
  it('issues an opaque HttpOnly session after login, enforces CSRF on cookie mutations, and revokes on logout', async () => {
    const store = new MemoryStore();
    const testEnv = { STORE: store } as WorkerEnv;
    const { customer, tokens } = await seedRealTenant(store);

    const wrongEmail = await worker.fetch(
      new Request('http://worker.test/login', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ email: 'someone-else@acme-foods.example.com', token: tokens.owner }).toString(),
      }),
      testEnv,
      ctx,
    );
    expect(wrongEmail.status).toBe(401);

    const login = await worker.fetch(
      new Request('https://worker.test/login', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ email: customer.owner.email, token: tokens.owner }).toString(),
      }),
      testEnv,
      ctx,
    );
    expect(login.status).toBe(303);
    const setCookie = login.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('ld_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Secure');
    const sessionToken = /ld_session=([^;]+)/.exec(setCookie)?.[1];
    expect(sessionToken).toBeTruthy();
    expect(sessionToken).not.toContain(customer.owner.email);
    const session = await store.getSessionByTokenHash(await hashToken(sessionToken!));
    expect(session?.orgId).toBe(customer.orgId);
    expect(session?.tokenHash).not.toBe(sessionToken);
    expect(session?.csrfTokenHash).not.toBe(sessionToken);

    const cookie = `ld_session=${sessionToken}`;
    const inbox = await worker.fetch(
      new Request('http://worker.test/api/inbox?at=2027-03-03T07:05:00%2B05:00', { headers: { cookie } }),
      testEnv,
      ctx,
    );
    expect(inbox.status).toBe(200);
    expect(((await inbox.json()) as { orgId: string }).orgId).toBe(customer.orgId);

    const htmlResponse = await worker.fetch(new Request('http://worker.test/inbox', { headers: { cookie } }), testEnv, ctx);
    expect(htmlResponse.status).toBe(200);
    const html = await htmlResponse.text();
    expect(html).toContain('action="/logout"');
    const csrf = /name="csrf" value="([a-f0-9]+)"/.exec(html)?.[1];
    expect(csrf).toBeTruthy();

    // Cookie-authenticated mutations require the CSRF token; bearer API requests do not.
    const noCsrf = await worker.fetch(
      new Request('http://worker.test/inbox/action', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ type: 'pause_duty', dutyId: 'morning-brief' }),
      }),
      testEnv,
      ctx,
    );
    expect(noCsrf.status).toBe(403);
    expect(await noCsrf.json()).toMatchObject({ ok: false, reason: 'csrf_failed' });

    const badLogout = await worker.fetch(
      new Request('http://worker.test/logout', {
        method: 'POST',
        headers: { cookie },
      }),
      testEnv,
      ctx,
    );
    expect(badLogout.status).toBe(403);
    expect((await store.getSessionByTokenHash(await hashToken(sessionToken!)))?.revokedAt).toBeUndefined();

    const logout = await worker.fetch(
      new Request('http://worker.test/logout', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ csrf: csrf! }).toString(),
      }),
      testEnv,
      ctx,
    );
    expect(logout.status).toBe(303);
    expect(logout.headers.get('set-cookie')).toContain('Max-Age=0');
    expect((await store.getSessionByTokenHash(await hashToken(sessionToken!)))?.revokedAt).toBeTruthy();

    const afterLogout = await worker.fetch(new Request('http://worker.test/api/inbox', { headers: { cookie } }), testEnv, ctx);
    expect(afterLogout.status).toBe(401);

    // Connector ingestion stays bearer-only; a browser cookie cannot enqueue events.
    const eventWithCookie = await worker.fetch(
      new Request('http://worker.test/api/events', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'restart', sourceId: 'restart_1', at: '2027-03-03T08:00:00+05:00' }),
      }),
      testEnv,
      ctx,
    );
    expect(eventWithCookie.status).toBe(401);
  });

  it('expires sessions and revokes all sessions when tokens are rotated', async () => {
    const store = new MemoryStore();
    const { customer, tokens } = await seedRealTenant(store);
    const principals = await store.listPrincipals(customer.orgId);
    const owner = principals.find((p) => p.role === 'owner')!;
    const nowIso = '2027-03-03T07:00:00.000Z';
    const { sessionToken } = await createSession(store, owner, nowIso, { ttlMs: 60_000 });
    expect(await authenticateSession(store, sessionToken, '2027-03-03T07:00:30.000Z')).not.toBeNull();
    expect(await authenticateSession(store, sessionToken, '2027-03-03T07:02:00.000Z')).toBeNull();

    const second = await createSession(store, owner, nowIso);
    expect(await authenticateSession(store, second.sessionToken, '2027-03-03T07:10:00.000Z')).not.toBeNull();
    expect(await store.revokeSessionsForOrg(customer.orgId, '2027-03-03T07:11:00.000Z')).toBeGreaterThan(0);
    expect(await authenticateSession(store, second.sessionToken, '2027-03-03T07:12:00.000Z')).toBeNull();
    expect(await store.deleteExpiredSessions('2027-03-03T08:00:00.000Z')).toBeGreaterThan(0);
    expect(tokens.owner).toContain('tok_org_acme-foods');
  });
});

describe('dead-letter queue alerting', () => {
  it('logs and posts a signed ops alert for DLQ messages and acknowledges them', async () => {
    const logSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = new MemoryStore();
    const fake = fakeTransport(() => ({ status: 200, bodyText: '{"ok":true}' }));
    const testEnv = {
      STORE: store,
      DELIVERY_TRANSPORT: fake.transport,
      OPS_ALERT_WEBHOOK_URL: 'https://ops.example.test/alerts',
      OPS_ALERT_WEBHOOK_SECRET: 'ops-alert-secret',
    } as WorkerEnv;
    const acked: string[] = [];
    const retried: string[] = [];
    const body = {
      orgId: 'org_acme-foods',
      kind: 'mail',
      sourceId: 'mail_poison_message',
      at: '2027-03-03T08:00:00+05:00',
    };
    const batch = {
      queue: 'ledger-desk-inbox-dlq',
      messages: [
        {
          id: 'dlq-msg-1',
          timestamp: Date.parse('2027-03-03T08:00:00+05:00'),
          attempts: 4,
          body,
          ack: () => acked.push('dlq-msg-1'),
          retry: () => retried.push('dlq-msg-1'),
        },
      ],
    } as unknown as MessageBatch<InboundQueueMessage>;
    await worker.queue(batch, testEnv);

    expect(acked).toEqual(['dlq-msg-1']);
    expect(retried).toEqual([]);
    expect(logSpy).toHaveBeenCalled();
    const logged = String(logSpy.mock.calls[0]?.[0] ?? '');
    expect(logged).toContain('"event":"dlq_message"');
    expect(logged).toContain('dlq-msg-1');
    logSpy.mockRestore();

    expect(fake.posts).toHaveLength(1);
    const post = fake.posts[0]!;
    expect(post.url).toBe('https://ops.example.test/alerts');
    expect(post.headers['x-ledgerdesk-idempotency-key']).toBe('dlq:ledger-desk-inbox-dlq:dlq-msg-1');
    const expectedSig = createHmac('sha256', 'ops-alert-secret')
      .update(`${post.headers['x-ledgerdesk-timestamp']}.${post.body}`)
      .digest('hex');
    expect(post.headers['x-ledgerdesk-signature']).toBe(`sha256=${expectedSig}`);
    const payload = JSON.parse(post.body) as { type: string; event: string; queue: string; messageId: string; attempts: number };
    expect(payload).toMatchObject({
      type: 'ops_alert',
      event: 'dlq_message',
      queue: 'ledger-desk-inbox-dlq',
      messageId: 'dlq-msg-1',
      attempts: 4,
    });
  });

  it('still acknowledges a DLQ message when the ops alert webhook fails', async () => {
    const logSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = new MemoryStore();
    const fake = fakeTransport(() => ({ status: 500, bodyText: 'down' }));
    const testEnv = {
      STORE: store,
      DELIVERY_TRANSPORT: fake.transport,
      OPS_ALERT_WEBHOOK_URL: 'https://ops.example.test/alerts',
      OPS_ALERT_WEBHOOK_SECRET: 'ops-alert-secret',
    } as WorkerEnv;
    const acked: string[] = [];
    const batch = {
      queue: 'ledger-desk-inbox-dlq',
      messages: [
        {
          id: 'dlq-msg-2',
          timestamp: Date.now(),
          attempts: 5,
          body: { bad: true },
          ack: () => acked.push('dlq-msg-2'),
          retry: () => undefined,
        },
      ],
    } as unknown as MessageBatch<InboundQueueMessage>;
    await worker.queue(batch, testEnv);
    expect(acked).toEqual(['dlq-msg-2']);
    expect(logSpy.mock.calls.some((call) => String(call[0]).includes('dlq_alert_failed'))).toBe(true);
    logSpy.mockRestore();
  });
});
