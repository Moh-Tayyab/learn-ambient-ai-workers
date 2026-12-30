/// <reference types="@cloudflare/workers-types" />
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  authenticateBearer,
  authenticateRequest,
  checkLoginRateLimit,
  clearLoginPair,
  clearSessionCookieHeader,
  createSession,
  csrfTokenForSession,
  recordLoginFailure,
  sessionCookieHeader,
  verifyCsrf,
  type RequestAuth,
} from './identity/auth.ts';
import { EnvVault } from './identity/keys.ts';
import { MemoryStore, type RecordStore } from './records/store.ts';
import { createNeonStore } from './records/neon-store.ts';
import { loadTenantConfig, type TenantConfig } from './records/tenant-config.ts';
import { loadProvisionedSources } from './sources/sources.ts';
import { SourcesMcpClient } from './sources/mcp-client.ts';
import { signSourcesToken } from './contracts/sources-auth.ts';
import { AskRunResultSchema } from './contracts/ask.ts';
import { parseSourcePayload, persistSourcePayload, type SourceKind } from './sources/ingest.ts';
import { WorkerEngine, type TimelineResult } from './duties/engine.ts';
import { getDuty, getDutyVersion } from './duties/definitions.ts';
import { isWorkingDay, localParts, localToEpochMs } from './money/calendar.ts';
import { scheduleSourceId } from './triggers/schedule.ts';
import { AiGatewayAdapter, ScriptedAdapter, WorkersAIAdapter, type ModelAdapter, type WorkersAIBinding } from './models/adapters.ts';
import type { ProviderId } from './contracts/models.ts';
import { Sandbox, type ActionExecutor } from './policy/sandbox-actions.ts';
import { deliverNotification, retryPendingNotificationDeliveries, sendOpsAlert, LiveActionWebhook, type DeliveryContext } from './delivery/outbound.ts';
import { FetchHttpTransport, type HttpTransport } from './delivery/transport.ts';
import type { DeliveryConfig } from './contracts/delivery.ts';
import { renderErrorHtml, renderInboxHtml, renderSignInHtml } from './inbox/web.ts';
import { getInboxModel, performInboxAction, recordInboxOpen, type InboxAction } from './inbox/service.ts';

export interface WorkerEnv {
  /** Neon Postgres connection string (secret). When absent, the local dev store is used. */
  DATABASE_URL?: string;
  /** Workers AI binding. */
  AI?: WorkersAIBinding;
  CLOUDFLARE_ACCOUNT_ID?: string;
  AI_GATEWAY_NAME?: string;
  /** Vault references: the Worker secret names are resolved through EnvVault at call time. */
  WORKERS_AI_TOKEN?: string;
  AI_GATEWAY_TOKEN?: string;
  /** Runtime bindings declared in wrangler.toml. */
  INBOX_QUEUE?: Queue<InboundQueueMessage>;
  TENANT_COORDINATOR?: DurableObjectNamespace;
  WATCH_BILLS_WORKFLOW?: Workflow;
  /** Outbound webhook signing secret (or a per-tenant ref resolved via EnvVault). */
  OUTBOUND_WEBHOOK_SECRET?: string;
  /** Name of the dead-letter queue this Worker also consumes for ops alerting. */
  INBOX_DLQ_NAME?: string;
  /** Optional ops webhook receiving dead-letter alerts (always logged as structured JSON). */
  OPS_ALERT_WEBHOOK_URL?: string;
  OPS_ALERT_WEBHOOK_SECRET?: string;
  /** Sandbox sources Worker reached only through its read-only MCP endpoint. */
  SOURCES_URL?: string;
  SOURCES_AUTH_SECRET?: string;
  /** Test seam: inject an in-memory store / delivery transport. Never production bindings. */
  STORE?: RecordStore;
  DELIVERY_TRANSPORT?: HttpTransport;
}

export interface InboundQueueMessage {
  orgId: string;
  kind: 'mail' | 'bank' | 'document' | 'calendar' | 'schedule' | 'restart';
  sourceId: string;
  at: string;
}

const InboundQueueMessageSchema = z.object({
  orgId: z.string().min(1),
  kind: z.enum(['mail', 'bank', 'document', 'calendar', 'schedule', 'restart']),
  sourceId: z.string().min(1),
  at: z.string().datetime({ offset: true }),
});

// Local development fallback. Production always uses Neon when DATABASE_URL is set.
const localStore = new MemoryStore();
const localVault = new EnvVault({});

function storeFor(env: WorkerEnv): RecordStore {
  if (env.STORE) return env.STORE;
  if (env.DATABASE_URL) return createNeonStore(env.DATABASE_URL);
  return localStore;
}

function vaultFor(env: WorkerEnv): EnvVault {
  return env.WORKERS_AI_TOKEN || env.AI_GATEWAY_TOKEN || env.OUTBOUND_WEBHOOK_SECRET
    ? new EnvVault(env as unknown as Record<string, unknown>)
    : localVault;
}

function liveDeliveryContext(env: WorkerEnv, store: RecordStore, config: TenantConfig): DeliveryContext | null {
  const delivery: DeliveryConfig | undefined = config.delivery;
  if (!delivery || delivery.mode !== 'live') return null;
  return {
    store,
    config: delivery,
    vault: vaultFor(env),
    transport: env.DELIVERY_TRANSPORT ?? new FetchHttpTransport(),
  };
}

function adaptersFor(env: WorkerEnv): Partial<Record<ProviderId, ModelAdapter>> {
  const adapters: Partial<Record<ProviderId, ModelAdapter>> = {};
  if (env.AI) {
    adapters['workers-ai'] = new WorkersAIAdapter(env.AI);
  } else {
    adapters['workers-ai'] = new ScriptedAdapter('workers-ai');
  }
  if (env.CLOUDFLARE_ACCOUNT_ID && env.AI_GATEWAY_NAME) {
    adapters['ai-gateway'] = new AiGatewayAdapter({
      accountId: env.CLOUDFLARE_ACCOUNT_ID,
      gatewayName: env.AI_GATEWAY_NAME,
    });
  } else {
    adapters['ai-gateway'] = new ScriptedAdapter('ai-gateway');
  }
  return adapters;
}

/**
 * Builds an engine for any provisioned tenant from its persisted tenant_configs profile.
 * No bundled scenario fixture is consulted here, so a real provisioned company gets its
 * own customer settings and a source boundary with none of another tenant's data.
 */
async function engineFor(env: WorkerEnv, orgId: string, store: RecordStore): Promise<WorkerEngine | null> {
  const config = await loadTenantConfig(store, orgId);
  if (!config) return null;
  const sources = await loadProvisionedSources(store, config.customer, config.createdAt);
  const delivery = liveDeliveryContext(env, store, config);
  const notify =
    delivery && delivery.config.notificationWebhookUrl
      ? async (notification: import('./contracts/tasks.ts').Notification, nowIso: string) => {
          await deliverNotification(delivery, notification, nowIso);
        }
      : undefined;
  return new WorkerEngine({
    store,
    sources,
    adapters: adaptersFor(env),
    vault: vaultFor(env),
    ...(notify ? { notify } : {}),
  });
}

async function actionExecutorFor(env: WorkerEnv, store: RecordStore, orgId: string): Promise<ActionExecutor> {
  const config = await loadTenantConfig(store, orgId);
  const delivery = config ? liveDeliveryContext(env, store, config) : null;
  if (delivery) return new LiveActionWebhook(delivery);
  return new Sandbox(store);
}

/** Tenant is always taken from the authenticated principal, never from a path or body. */
async function requireRequestPrincipal(
  env: WorkerEnv,
  request: Request,
  nowIso?: string,
): Promise<{ store: RecordStore; auth: RequestAuth | null; principal: import('./contracts/identity.ts').Principal | null }> {
  const store = storeFor(env);
  const auth = await authenticateRequest(store, request, nowIso);
  return { store, auth, principal: auth?.principal ?? null };
}

async function requireBearerPrincipal(env: WorkerEnv, request: Request) {
  const store = storeFor(env);
  const principal = await authenticateBearer(store, request.headers.get('authorization'));
  return { store, principal };
}

function isSecureRequest(request: Request): boolean {
  return new URL(request.url).protocol === 'https:';
}

/** Cloudflare sets CF-Connecting-IP for every edge request; never trust a body/path value. */
function clientIpFor(request: Request): string {
  return request.headers.get('cf-connecting-ip')?.trim() || 'unknown';
}

const app = new Hono<{ Bindings: WorkerEnv }>();

app.get('/', async (c) => {
  const { auth } = await requireRequestPrincipal(c.env, c.req.raw);
  if (auth?.method === 'session') return c.redirect('/inbox', 303);
  return c.html(renderSignInHtml());
});
app.get('/healthz', (c) => c.json({ ok: true, service: 'ambient-step-02-worker' }));

const AskQuestionSchema = z.object({
  question: z.string().min(1).max(1000),
  at: z.string().datetime({ offset: true }).optional(),
});

/**
 * Level-0 direct question endpoint. The tenant comes from the verified principal only; the
 * worker reads the tenant's source snapshot through the read-only MCP tools on a simulated
 * clock and records the run budget and cost. Nothing is paid, changed or sent.
 */
app.post('/api/ask', async (c) => {
  const { store, auth, principal } = await requireRequestPrincipal(c.env, c.req.raw);
  if (!auth || !principal) return c.json({ error: 'unauthorized' }, 401);
  const raw = await c.req.json().catch(() => null);
  const parsed = AskQuestionSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: 'invalid_question', issues: parsed.error.issues }, 400);
  }
  if (!c.env.SOURCES_URL || !c.env.SOURCES_AUTH_SECRET) {
    return c.json({ error: 'sources_not_configured', message: 'SOURCES_URL and SOURCES_AUTH_SECRET are required.' }, 503);
  }
  const engine = await engineFor(c.env, principal.orgId, store);
  if (!engine) return c.json({ error: 'tenant_not_provisioned' }, 404);
  const nowIso = parsed.data.at ?? c.req.query('at') ?? new Date().toISOString();
  const token = await signSourcesToken(c.env.SOURCES_AUTH_SECRET, { orgId: principal.orgId });
  const client = new SourcesMcpClient({ url: c.env.SOURCES_URL, token });
  try {
    const result = await engine.answerLevel0Question({
      question: parsed.data.question,
      nowIso,
      sourcesReader: client,
    });
    const checked = AskRunResultSchema.parse(result);
    return c.json(checked, checked.ok ? 200 : 422);
  } finally {
    await client.close();
  }
});

async function parseLoginCredentials(request: Request): Promise<{ email: string; token: string } | null> {
  const contentType = request.headers.get('content-type') ?? '';
  try {
    if (contentType.includes('application/json')) {
      const body = (await request.json()) as { email?: unknown; token?: unknown };
      const email = typeof body.email === 'string' ? body.email.trim() : '';
      const token = typeof body.token === 'string' ? body.token.trim() : '';
      return email && token ? { email, token } : null;
    }
    const params = new URLSearchParams(await request.text());
    const email = (params.get('email') ?? '').trim();
    const token = (params.get('token') ?? '').trim();
    return email && token ? { email, token } : null;
  } catch {
    return null;
  }
}

app.post('/login', async (c) => {
  const credentials = await parseLoginCredentials(c.req.raw);
  if (!credentials) return c.html(renderSignInHtml('Email and access token are required.'), 400);
  const store = storeFor(c.env);
  const nowIso = new Date().toISOString();
  const limit = await checkLoginRateLimit(store, clientIpFor(c.req.raw), credentials.email, nowIso);
  if (!limit.allowed) {
    c.header('Retry-After', String(limit.retryAfterSeconds));
    if ((c.req.header('accept') ?? '').includes('application/json')) {
      return c.json({ error: 'rate_limited', retryAfterSeconds: limit.retryAfterSeconds }, 429);
    }
    return c.html(
      renderSignInHtml(`Too many failed sign-in attempts. Try again in ${limit.retryAfterSeconds} seconds.`),
      429,
    );
  }
  const principal = await authenticateBearer(store, `Bearer ${credentials.token}`);
  if (!principal || principal.email.toLowerCase() !== credentials.email.toLowerCase()) {
    await recordLoginFailure(store, limit, nowIso);
    return c.html(renderSignInHtml('Email or access token did not match.'), 401);
  }
  await clearLoginPair(store, limit.pairKey);
  const { sessionToken, csrfToken } = await createSession(store, principal, nowIso);
  c.header('set-cookie', sessionCookieHeader(sessionToken, { secure: isSecureRequest(c.req.raw) }));
  if ((c.req.header('accept') ?? '').includes('application/json')) {
    return c.json({ ok: true, orgId: principal.orgId, role: principal.role, csrfToken });
  }
  return c.redirect('/inbox', 303);
});

app.post('/logout', async (c) => {
  const { store, auth } = await requireRequestPrincipal(c.env, c.req.raw);
  if (!auth) return c.redirect('/', 303);
  if (auth.method !== 'session' || !auth.session) return c.json({ error: 'session_required' }, 400);
  const contentType = c.req.header('content-type') ?? '';
  let csrf = c.req.header('x-csrf-token') ?? '';
  if (!csrf && !contentType.includes('application/json')) {
    const form = await c.req.raw.formData().catch(() => null);
    csrf = form ? String(form.get('csrf') ?? '') : '';
  }
  if (!(await verifyCsrf(auth.session, csrf))) {
    return c.html(renderErrorHtml(403, 'Invalid or missing CSRF token.'), 403);
  }
  await store.revokeSession(auth.session.tokenHash, new Date().toISOString());
  c.header('set-cookie', clearSessionCookieHeader({ secure: isSecureRequest(c.req.raw) }));
  if ((c.req.header('accept') ?? '').includes('application/json')) return c.json({ ok: true });
  return c.redirect('/', 303);
});

app.get('/inbox', async (c) => {
  const { store, auth, principal } = await requireRequestPrincipal(c.env, c.req.raw);
  if (!auth || !principal) return c.html(renderErrorHtml(401, 'Sign in with a bearer token or browser session. The company comes from your identity only.'), 401);
  const nowIso = c.req.query('at') ?? new Date().toISOString();
  const engine = await engineFor(c.env, principal.orgId, store);
  const sources = engine?.sources;
  const model = await getInboxModel(store, principal, nowIso, sources);
  const csrfToken = auth.method === 'session' && auth.sessionToken ? await csrfTokenForSession(auth.sessionToken) : undefined;
  return c.html(renderInboxHtml(model, { ...(csrfToken ? { csrfToken } : {}), showLogout: auth.method === 'session' }));
});

app.get('/api/inbox', async (c) => {
  const { store, auth, principal } = await requireRequestPrincipal(c.env, c.req.raw);
  if (!auth || !principal) return c.json({ error: 'unauthorized' }, 401);
  const nowIso = c.req.query('at') ?? new Date().toISOString();
  const engine = await engineFor(c.env, principal.orgId, store);
  const model = await getInboxModel(store, principal, nowIso, engine?.sources);
  return c.json(model);
});

async function parseAction(request: Request): Promise<{ action: InboxAction | null; csrf?: string }> {
  const contentType = request.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    const body = (await request.json()) as Record<string, unknown>;
    const csrf = typeof body.csrf === 'string' ? body.csrf : undefined;
    return { action: body as unknown as InboxAction, ...(csrf ? { csrf } : {}) };
  }
  const form = await request.formData();
  const csrfValue = form.get('csrf');
  const csrf = csrfValue ? String(csrfValue) : undefined;
  const type = String(form.get('type') ?? '');
  const note = form.get('note');
  const base = note ? { note: String(note) } : {};
  let action: InboxAction | null = null;
  switch (type) {
    case 'approve_option':
      action = { type, taskId: String(form.get('taskId') ?? ''), optionId: String(form.get('optionId') ?? ''), ...base };
      break;
    case 'reject_option':
      action = {
        type,
        taskId: String(form.get('taskId') ?? ''),
        ...(form.get('optionId') ? { optionId: String(form.get('optionId')) } : {}),
        ...base,
      };
      break;
    case 'edit_draft':
      action = {
        type,
        taskId: String(form.get('taskId') ?? ''),
        draftId: String(form.get('draftId') ?? ''),
        subject: String(form.get('subject') ?? ''),
        body: String(form.get('body') ?? ''),
      };
      break;
    case 'pause_duty':
      action = { type, dutyId: String(form.get('dutyId') ?? ''), ...base };
      break;
    case 'resume_duty':
      action = { type, dutyId: String(form.get('dutyId') ?? '') };
      break;
    case 'disconnect_source':
      action = { type, source: String(form.get('source') ?? 'all') as 'mail' | 'bank' | 'calendar' | 'documents' | 'all', ...base };
      break;
    case 'reconnect_source':
      action = { type, source: String(form.get('source') ?? '') };
      break;
    case 'add_memory':
      action = {
        type,
        text: String(form.get('text') ?? ''),
        scope: { type: (String(form.get('scopeType') ?? 'org') as 'org' | 'invoice' | 'supplier' | 'duty'), ...(form.get('scopeTarget') ? { target: String(form.get('scopeTarget')) } : {}) },
      };
      break;
    case 'delete_memory':
      action = { type, ruleId: String(form.get('ruleId') ?? '') };
      break;
    case 'approve_pending':
    case 'reject_pending':
      action = { type, approvalId: String(form.get('approvalId') ?? ''), ...base };
      break;
    default:
      action = null;
  }
  return { action, ...(csrf ? { csrf } : {}) };
}

app.post('/inbox/action', async (c) => {
  const { store, auth, principal } = await requireRequestPrincipal(c.env, c.req.raw);
  if (!auth || !principal) return c.html(renderErrorHtml(401, 'Sign in required.'), 401);
  const { action, csrf } = await parseAction(c.req.raw);
  if (!action) return c.html(renderErrorHtml(400, 'Unknown inbox action.'), 400);
  if (auth.method === 'session') {
    const provided = c.req.header('x-csrf-token') ?? csrf ?? '';
    if (!auth.session || !(await verifyCsrf(auth.session, provided))) {
      if ((c.req.header('accept') ?? '').includes('application/json')) {
        return c.json({ ok: false, reason: 'csrf_failed' }, 403);
      }
      return c.html(renderErrorHtml(403, 'Invalid or missing CSRF token.'), 403);
    }
  }
  if (action.type === 'reject_option' || action.type === 'approve_option') {
    await recordInboxOpen(store, principal, action.taskId, new Date().toISOString());
  }
  const engine = await engineFor(c.env, principal.orgId, store);
  const executor = await actionExecutorFor(c.env, store, principal.orgId);
  const result = await performInboxAction(store, executor, engine, principal, action, new Date().toISOString());
  if ((c.req.header('accept') ?? '').includes('application/json')) {
    return c.json(result, result.ok ? 200 : 409);
  }
  if (!result.ok) return c.html(renderErrorHtml(409, result.reason), 409);
  return c.redirect('/inbox', 303);
});

app.get('/api/tasks/:taskId', async (c) => {
  const { store, auth, principal } = await requireRequestPrincipal(c.env, c.req.raw);
  if (!auth || !principal) return c.json({ error: 'unauthorized' }, 401);
  const task = await store.get('tasks', principal.orgId, c.req.param('taskId'));
  if (!task) return c.json({ error: 'not_found' }, 404);
  return c.json(task);
});

app.get('/api/notifications', async (c) => {
  const { store, auth, principal } = await requireRequestPrincipal(c.env, c.req.raw);
  if (!auth || !principal) return c.json({ error: 'unauthorized' }, 401);
  return c.json(await store.list('notifications', principal.orgId));
});

app.get('/api/activity', async (c) => {
  const { store, auth, principal } = await requireRequestPrincipal(c.env, c.req.raw);
  if (!auth || !principal) return c.json({ error: 'unauthorized' }, 401);
  return c.json(await store.list('activity', principal.orgId));
});

app.get('/api/approvals', async (c) => {
  const { store, auth, principal } = await requireRequestPrincipal(c.env, c.req.raw);
  if (!auth || !principal) return c.json({ error: 'unauthorized' }, 401);
  if (principal.role !== 'owner') return c.json({ error: 'forbidden' }, 403);
  return c.json(await store.list('approvals', principal.orgId));
});

const InboundEventInputSchema = z.object({
  kind: z.enum(['mail', 'bank', 'document', 'calendar', 'schedule', 'restart']),
  sourceId: z.string().min(1).max(200),
  at: z.string().datetime({ offset: true }).optional(),
  payload: z.unknown().optional(),
});

function sourceKindFor(kind: InboundQueueMessage['kind']): SourceKind | null {
  if (kind === 'mail' || kind === 'bank' || kind === 'document' || kind === 'calendar') return kind;
  return null;
}

/**
 * Authenticated event ingestion endpoint for real mail/bank/calendar/document connectors.
 * Tenant orgId is ALWAYS derived from the verified bearer principal, never from the body.
 */
app.post('/api/events', async (c) => {
  const { store, principal } = await requireBearerPrincipal(c.env, c.req.raw);
  if (!principal) return c.json({ error: 'unauthorized' }, 401);
  if (principal.role === 'viewer') return c.json({ error: 'forbidden' }, 403);

  const rawBody = await c.req.json().catch(() => null);
  const parsed = InboundEventInputSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'invalid_event', issues: parsed.error.issues }, 400);
  }

  const sourceKind = sourceKindFor(parsed.data.kind);
  if (sourceKind) {
    if (parsed.data.payload === undefined) {
      return c.json({ error: 'invalid_payload', message: `A ${parsed.data.kind} event requires the connector payload.` }, 400);
    }
    const validated = parseSourcePayload(sourceKind, parsed.data.sourceId, parsed.data.payload);
    if (!validated.ok) {
      return c.json({ error: 'invalid_payload', issues: validated.issues }, 400);
    }
    await persistSourcePayload(store, principal.orgId, validated.payload);
  } else if (parsed.data.payload !== undefined) {
    return c.json({ error: 'invalid_payload', message: `${parsed.data.kind} events do not accept a source payload.` }, 400);
  }

  const message: InboundQueueMessage = {
    orgId: principal.orgId,
    kind: parsed.data.kind,
    sourceId: parsed.data.sourceId,
    at: parsed.data.at ?? new Date().toISOString(),
  };

  if (c.env.INBOX_QUEUE) {
    await c.env.INBOX_QUEUE.send(message);
    return c.json({ ok: true, queued: true, orgId: message.orgId, kind: message.kind, sourceId: message.sourceId }, 202);
  }

  await dispatchInbound(c.env, store, message);
  return c.json({ ok: true, queued: false, orgId: message.orgId, kind: message.kind, sourceId: message.sourceId }, 202);
});

export default {
  fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Response | Promise<Response> {
    void ctx;
    return app.fetch(request, env);
  },

  /**
   * Cron trigger. Enumerates every provisioned tenant from the record store (never a bundled
   * fixture list), checks each active morning-brief duty against its own persisted schedule
   * and timezone, and emits at most one due wakeup per tenant within the catch-up window.
   */
  async scheduled(event: ScheduledController, env: WorkerEnv, ctx: ExecutionContext): Promise<void> {
    void ctx;
    const store = storeFor(env);
    const at = new Date(event.scheduledTime).toISOString();
    const nowMs = event.scheduledTime;
    const catchUpWindowMs = 4 * 60 * 60_000;
    const jobs: InboundQueueMessage[] = [];
    await store.deleteExpiredSessions(at).catch(() => undefined);
    await store.deleteExpiredLoginAttempts(at).catch(() => undefined);
    const orgIds = await store.listOrgIds();
    for (const orgId of orgIds) {
      const config = await loadTenantConfig(store, orgId);
      if (!config) continue; // tenant profile not provisioned yet
      const delivery = liveDeliveryContext(env, store, config);
      if (delivery && delivery.config.notificationWebhookUrl) {
        // Retry failed/pending task notifications with the same idempotency key.
        await retryPendingNotificationDeliveries(delivery, orgId, at).catch(() => undefined);
      }
      const duty = await getDuty(store, orgId, 'morning-brief');
      if (!duty || duty.status !== 'active') continue;
      const version = await getDutyVersion(store, orgId, duty.id, duty.currentVersion);
      const time = version?.schedule.time;
      if (!version || !time) continue;
      const [hour, minute] = time.split(':').map(Number);
      if (hour === undefined || minute === undefined) continue;
      const offsetMinutes = config.customer.utcOffsetMinutes;
      const localDate = localParts(at, offsetMinutes).date;
      if (version.schedule.workingDaysOnly && !isWorkingDay(localDate)) continue;
      const dueMs = localToEpochMs(localDate, hour, minute, offsetMinutes);
      if (nowMs < dueMs || nowMs - dueMs > catchUpWindowMs) continue;
      const sourceId = scheduleSourceId(duty.id, localDate);
      const alreadyHandled = await store.get('event_keys', orgId, `${duty.id}:${sourceId}`);
      if (alreadyHandled) continue;
      jobs.push({ orgId, kind: 'schedule', sourceId, at });
    }
    if (env.INBOX_QUEUE) {
      for (const job of jobs) await env.INBOX_QUEUE.send(job);
    } else {
      for (const job of jobs) await dispatchInbound(env, store, job);
    }
  },

  /**
   * Queue consumer: one message per source event; processing is per tenant, dedupe first.
   * Batches from the dead-letter queue are logged and sent to the optional ops webhook, then
   * acknowledged so a poison message cannot cycle forever.
   */
  async queue(batch: MessageBatch<InboundQueueMessage>, env: WorkerEnv): Promise<void> {
    const store = storeFor(env);
    const dlqName = env.INBOX_DLQ_NAME ?? 'ledger-desk-inbox-dlq';
    if (batch.queue === dlqName) {
      const transport = env.DELIVERY_TRANSPORT ?? new FetchHttpTransport();
      const at = new Date().toISOString();
      for (const message of batch.messages) {
        const timestamp = typeof message.timestamp === 'number' && Number.isFinite(message.timestamp)
          ? new Date(message.timestamp).toISOString()
          : at;
        const result = await sendOpsAlert(
          { transport, url: env.OPS_ALERT_WEBHOOK_URL, secret: env.OPS_ALERT_WEBHOOK_SECRET },
          {
            queue: batch.queue,
            messageId: String(message.id ?? 'unknown'),
            attempts: typeof message.attempts === 'number' ? message.attempts : 0,
            messageAt: timestamp,
            body: message.body,
          },
          at,
        );
        if (!result.sent && env.OPS_ALERT_WEBHOOK_URL) {
          console.error(JSON.stringify({ event: 'dlq_alert_failed', messageId: message.id, error: result.error, statusCode: result.statusCode }));
        }
        message.ack();
      }
      return;
    }
    for (const message of batch.messages) {
      try {
        await dispatchInbound(env, store, message.body);
        message.ack();
      } catch (error) {
        console.error(JSON.stringify({
          event: 'inbound_message_failed',
          queue: batch.queue,
          messageId: message.id,
          attempts: message.attempts,
          error: error instanceof Error ? error.message : String(error),
        }));
        // Leave for retry; the action key / source event key makes redelivery safe.
        message.retry();
      }
    }
  },
};

async function executeInbound(env: WorkerEnv, store: RecordStore, msg: InboundQueueMessage): Promise<TimelineResult | null> {
  const engine = await engineFor(env, msg.orgId, store);
  if (!engine) return null;
  const kindMap: Record<InboundQueueMessage['kind'], 'message' | 'bank_row' | 'document_change' | 'calendar_change' | 'schedule' | 'restart'> = {
    mail: 'message',
    bank: 'bank_row',
    document: 'document_change',
    calendar: 'calendar_change',
    schedule: 'schedule',
    restart: 'restart',
  };
  return engine.handleTimelineItem({
    at: msg.at,
    kind: kindMap[msg.kind],
    sourceId: msg.sourceId,
    description: 'Queued trigger',
  });
}

/**
 * Sends inbound work through the tenant's Durable Object when the binding exists, so two
 * events for one org are serialised by the runtime. The org id comes from the verified
 * principal / trusted trigger before the stub is requested; a caller cannot choose another
 * tenant's object through a request parameter.
 */
async function dispatchInbound(env: WorkerEnv, store: RecordStore, msg: InboundQueueMessage): Promise<TimelineResult | null> {
  if (env.TENANT_COORDINATOR) {
    const id = env.TENANT_COORDINATOR.idFromName(msg.orgId);
    const stub = env.TENANT_COORDINATOR.get(id);
    const response = await stub.fetch('https://tenant-coordinator/inbound', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(msg),
    });
    if (!response.ok) throw new Error(`Tenant coordinator failed with HTTP ${response.status}`);
    const body = (await response.json()) as { ok?: boolean; result?: TimelineResult | null; error?: string };
    if (!body.ok) throw new Error(body.error ?? 'Tenant coordinator rejected the inbound event');
    return body.result ?? null;
  }
  return executeInbound(env, store, msg);
}

/**
 * Per-tenant Durable Object: serialises execution for one orgId so two events for the same
 * tenant cannot race. The engine runs inside the object's single-threaded chain; the queue
 * retries on a 5xx because the work failed, not because it succeeded.
 */
export class TenantCoordinator implements DurableObject {
  private readonly state: DurableObjectState;
  private readonly env: WorkerEnv;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(state: DurableObjectState, env: WorkerEnv) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'POST') {
      return Response.json({ ok: false, error: 'method_not_allowed' }, { status: 405 });
    }
    const parsed = InboundQueueMessageSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json({ ok: false, error: 'invalid_message' }, { status: 400 });
    }
    const message: InboundQueueMessage = parsed.data;
    const run = this.chain.then(async () => {
      const store = storeFor(this.env);
      const result = await executeInbound(this.env, store, message);
      await this.state.storage.put('lastSeenAt', new Date().toISOString());
      return { ok: true, result };
    });
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    try {
      return Response.json(await run);
    } catch (error) {
      return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 500 });
    }
  }

  async alarm(): Promise<void> {
    await this.state.storage.delete('lastSeenAt');
  }
}

/**
 * Durable workflow for the reference-day watch-bills decision: observe, recompute, notify.
 * The actual state lives in the business record, so a workflow restart resumes from the
 * stored task/revision/event keys and never sends a duplicate alert.
 */
export class WatchBillsWorkflow extends WorkflowEntrypoint<WorkerEnv, { orgId: string; sourceId: string; at: string }> {
  override async run(
    event: WorkflowEvent<{ orgId: string; sourceId: string; at: string }>,
    step: WorkflowStep,
  ): Promise<unknown> {
    const { orgId, sourceId, at } = event.payload;
    const observed = await step.do('record observation', async () => {
      const store = storeFor(this.env);
      const kind: InboundQueueMessage['kind'] = sourceId.startsWith('txn_') || sourceId.startsWith('bank') ? 'bank' : 'mail';
      const result = await dispatchInbound(this.env, store, { orgId, kind, sourceId, at });
      return { handled: result !== null, ...(result?.outcome ? { outcome: result.outcome } : {}) };
    });
    return observed;
  }
}
