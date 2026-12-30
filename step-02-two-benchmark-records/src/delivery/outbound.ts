import type { DeliveryConfig } from '../contracts/delivery.ts';
import type { DeliveryAttempt } from '../contracts/delivery.ts';
import type { Notification } from '../contracts/tasks.ts';
import type { KeyVault } from '../identity/keys.ts';
import type { RecordStore } from '../records/store.ts';
import { randomId, sha256Hex } from '../crypto.ts';
import type {
  ActionExecutor,
  SandboxLookup,
  SandboxMessage,
  SandboxPayInput,
  SandboxPaymentReceipt,
  SandboxRunChangeInput,
  SandboxRunChangeReceipt,
  SandboxSendInput,
} from '../policy/sandbox-actions.ts';
import type { HttpTransport } from './transport.ts';

export class UncertainDeliveryError extends Error {
  readonly uncertain = true;
}

export interface DeliveryContext {
  store: RecordStore;
  config: DeliveryConfig;
  vault: KeyVault;
  transport: HttpTransport;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function postSignedRaw(
  transport: HttpTransport,
  url: string,
  secret: string | undefined,
  payload: unknown,
  idempotencyKey: string,
  nowIso: string,
): Promise<{ status: number; bodyText: string }> {
  const body = JSON.stringify(payload);
  const timestamp = nowIso;
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-ledgerdesk-timestamp': timestamp,
    'x-ledgerdesk-idempotency-key': idempotencyKey,
  };
  if (secret) {
    const signature = await hmacHex(secret, `${timestamp}.${body}`);
    headers['x-ledgerdesk-signature'] = `sha256=${signature}`;
  }
  try {
    return await transport.post(url, body, headers);
  } catch (error) {
    throw new UncertainDeliveryError(`Outbound webhook request failed before a response: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function postSigned(
  ctx: DeliveryContext,
  url: string,
  payload: unknown,
  idempotencyKey: string,
  nowIso: string,
): Promise<{ status: number; bodyText: string }> {
  const secret = await ctx.vault.resolve(ctx.config.secretRef);
  if (!secret) {
    throw new Error(`Outbound webhook secret ${ctx.config.secretRef} is not provisioned in the vault.`);
  }
  return postSignedRaw(ctx.transport, url, secret, payload, idempotencyKey, nowIso);
}

export interface OpsAlertContext {
  transport: HttpTransport;
  url?: string;
  secret?: string;
}

export interface DeadLetterAlert {
  queue: string;
  messageId: string;
  attempts: number;
  messageAt: string;
  body: unknown;
}

export interface OpsAlertResult {
  logged: true;
  sent: boolean;
  statusCode?: number;
  error?: string;
}

/**
 * Reports a dead-letter queue message to structured logs and, when configured, an ops
 * webhook. Never throws: a broken alert receiver must not make the DLQ loop forever.
 */
export async function sendOpsAlert(
  ctx: OpsAlertContext,
  alert: DeadLetterAlert,
  nowIso: string,
): Promise<OpsAlertResult> {
  const bodyText = (() => {
    try {
      return JSON.stringify(alert.body) ?? String(alert.body);
    } catch {
      return String(alert.body);
    }
  })();
  const summary = {
    event: 'dlq_message',
    queue: alert.queue,
    messageId: alert.messageId,
    attempts: alert.attempts,
    messageAt: alert.messageAt,
    at: nowIso,
    bodyPreview: bodyText.slice(0, 2000),
  };
  console.error(JSON.stringify(summary));
  if (!ctx.url) return { logged: true, sent: false };
  try {
    const response = await postSignedRaw(
      ctx.transport,
      ctx.url,
      ctx.secret,
      {
        type: 'ops_alert',
        event: 'dlq_message',
        queue: alert.queue,
        messageId: alert.messageId,
        attempts: alert.attempts,
        messageAt: alert.messageAt,
        at: nowIso,
        body: alert.body,
      },
      `dlq:${alert.queue}:${alert.messageId}`,
      nowIso,
    );
    if (response.status >= 200 && response.status < 300) {
      return { logged: true, sent: true, statusCode: response.status };
    }
    return { logged: true, sent: false, statusCode: response.status, error: `HTTP ${response.status}` };
  } catch (error) {
    return { logged: true, sent: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function parseJsonObject(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Delivers one task notification to the tenant's configured webhook. The attempt row is
 * written before the request leaves and is idempotent by notification id, so retries are safe
 * and a crash never loses the pending delivery.
 */
export async function deliverNotification(
  ctx: DeliveryContext,
  notification: Notification,
  nowIso: string,
): Promise<DeliveryAttempt> {
  const url = ctx.config.notificationWebhookUrl;
  const orgId = notification.orgId;
  const id = `notification:${notification.id}`;
  const existing = await ctx.store.get<DeliveryAttempt>('delivery_attempts', orgId, id);
  if (existing?.status === 'delivered') return existing;
  if (!url) throw new Error('Live notification delivery is enabled but no notification webhook URL is configured.');

  const attempts = (existing?.attempts ?? 0) + 1;
  const pending: DeliveryAttempt = {
    id,
    orgId,
    kind: 'notification',
    dedupeKey: notification.id,
    status: 'pending',
    attempts,
    url,
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
    notification,
  };
  await ctx.store.put('delivery_attempts', orgId, id, pending);

  const payload = {
    type: 'notification',
    orgId,
    notificationId: notification.id,
    taskId: notification.taskId,
    channel: notification.channel,
    recipientUserId: notification.recipientUserId,
    headline: notification.headline,
    body: notification.body,
    at: notification.at,
    link: '/inbox',
  };

  try {
    const response = await postSigned(ctx, url, payload, notification.id, nowIso);
    if (response.status >= 200 && response.status < 300) {
      const delivered: DeliveryAttempt = {
        ...pending,
        status: 'delivered',
        statusCode: response.status,
        updatedAt: nowIso,
      };
      await ctx.store.put('delivery_attempts', orgId, id, delivered);
      return delivered;
    }
    const failed: DeliveryAttempt = {
      ...pending,
      status: 'failed',
      statusCode: response.status,
      lastError: `HTTP ${response.status}`,
      updatedAt: nowIso,
    };
    await ctx.store.put('delivery_attempts', orgId, id, failed);
    return failed;
  } catch (error) {
    const failed: DeliveryAttempt = {
      ...pending,
      status: 'failed',
      lastError: error instanceof Error ? error.message : String(error),
      updatedAt: nowIso,
    };
    await ctx.store.put('delivery_attempts', orgId, id, failed);
    return failed;
  }
}

/** Retries pending/failed notification deliveries with the same idempotency key. */
export async function retryPendingNotificationDeliveries(
  ctx: DeliveryContext,
  orgId: string,
  nowIso: string,
): Promise<number> {
  if (!ctx.config.notificationWebhookUrl) return 0;
  const rows = await ctx.store.list<DeliveryAttempt>('delivery_attempts', orgId);
  let attempted = 0;
  for (const row of rows) {
    if (row.kind !== 'notification' || row.status === 'delivered') continue;
    const notification = row.notification as Notification | undefined;
    if (!notification?.id) continue;
    attempted += 1;
    await deliverNotification(ctx, notification, nowIso);
  }
  return attempted;
}

function str(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * Live consequential action delivery: sends the already-approved action to the tenant's
 * action webhook with an HMAC signature and idempotency key. It implements the same executor
 * interface as the sandbox, but genuinely uses the result returned by the receiver.
 */
export class LiveActionWebhook implements ActionExecutor {
  readonly mode = 'live' as const;
  private readonly ctx: DeliveryContext;

  constructor(ctx: DeliveryContext) {
    this.ctx = ctx;
  }

  private actionUrl(): string {
    if (!this.ctx.config.actionWebhookUrl) {
      throw new Error('Live action delivery is enabled but no action webhook URL is configured.');
    }
    return this.ctx.config.actionWebhookUrl;
  }

  private async execute<T extends Record<string, unknown>>(args: {
    orgId: string;
    actionKey: string;
    kindDetail: 'message' | 'run_change' | 'payment';
    action: 'send_reply' | 'pay_invoice' | 'change_payment_run';
    payload: Record<string, unknown>;
    nowIso: string;
    build: (response: Record<string, unknown>, statusCode: number) => T;
  }): Promise<T> {
    const url = this.actionUrl();
    const id = `action:${args.actionKey}`;
    const existing = await this.ctx.store.get<DeliveryAttempt>('delivery_attempts', args.orgId, id);
    if (existing?.status === 'delivered' && existing.result && existing.kindDetail === args.kindDetail) {
      return existing.result as unknown as T;
    }
    const attempts = (existing?.attempts ?? 0) + 1;
    const pending: DeliveryAttempt = {
      id,
      orgId: args.orgId,
      kind: 'action',
      kindDetail: args.kindDetail,
      dedupeKey: args.actionKey,
      status: 'pending',
      attempts,
      url,
      createdAt: existing?.createdAt ?? args.nowIso,
      updatedAt: args.nowIso,
    };
    await this.ctx.store.put('delivery_attempts', args.orgId, id, pending);

    let response: { status: number; bodyText: string };
    try {
      response = await postSigned(
        this.ctx,
        url,
        { type: 'action', action: args.action, idempotencyKey: args.actionKey, ...args.payload },
        args.actionKey,
        args.nowIso,
      );
    } catch (error) {
      const uncertain = error instanceof Error && (error as { uncertain?: boolean }).uncertain === true;
      const failed: DeliveryAttempt = {
        ...pending,
        status: uncertain ? 'unknown' : 'failed',
        lastError: error instanceof Error ? error.message : String(error),
        updatedAt: args.nowIso,
      };
      await this.ctx.store.put('delivery_attempts', args.orgId, id, failed);
      throw error;
    }

    if (response.status < 200 || response.status >= 300) {
      const failed: DeliveryAttempt = {
        ...pending,
        status: 'failed',
        statusCode: response.status,
        lastError: `HTTP ${response.status}`,
        updatedAt: args.nowIso,
      };
      await this.ctx.store.put('delivery_attempts', args.orgId, id, failed);
      throw new Error(`Outbound action webhook returned HTTP ${response.status}`);
    }

    const responseBody = parseJsonObject(response.bodyText);
    const record = args.build(responseBody, response.status);
    const delivered: DeliveryAttempt = {
      ...pending,
      status: 'delivered',
      statusCode: response.status,
      result: record,
      updatedAt: args.nowIso,
    };
    await this.ctx.store.put('delivery_attempts', args.orgId, id, delivered);
    return record;
  }

  async sendReply(input: SandboxSendInput): Promise<SandboxMessage> {
    const bodyHash = await sha256Hex(input.body);
    return this.execute<SandboxMessage & Record<string, unknown>>({
      orgId: input.orgId,
      actionKey: input.actionKey,
      kindDetail: 'message',
      action: 'send_reply',
      nowIso: input.nowIso,
      payload: {
        orgId: input.orgId,
        actionKey: input.actionKey,
        from: input.from,
        to: input.to,
        subject: input.subject,
        body: input.body,
        bodyHash,
        sentAt: input.nowIso,
      },
      build: (response, statusCode) => ({
        id: input.actionKey,
        actionKey: input.actionKey,
        orgId: input.orgId,
        messageId: str(response.messageId, randomId('lmsg')),
        from: input.from,
        to: input.to,
        subject: input.subject,
        body: input.body,
        bodyHash,
        sentAt: input.nowIso,
        simulated: false,
        providerStatusCode: statusCode,
      }),
    });
  }

  async changePaymentRun(input: SandboxRunChangeInput): Promise<SandboxRunChangeReceipt> {
    return this.execute<SandboxRunChangeReceipt & Record<string, unknown>>({
      orgId: input.orgId,
      actionKey: input.actionKey,
      kindDetail: 'run_change',
      action: 'change_payment_run',
      nowIso: input.nowIso,
      payload: {
        orgId: input.orgId,
        actionKey: input.actionKey,
        runId: input.runId,
        invoiceNumber: input.invoiceNumber,
      },
      build: (response) => ({
        id: input.actionKey,
        actionKey: input.actionKey,
        orgId: input.orgId,
        runId: input.runId,
        invoiceNumber: input.invoiceNumber,
        removed: true,
        alreadyRemoved: false,
        remainingInvoiceNumbers: stringList(response.remainingInvoiceNumbers),
        changedAt: input.nowIso,
        simulated: false,
      }),
    });
  }

  async payInvoice(input: SandboxPayInput): Promise<SandboxPaymentReceipt> {
    return this.execute<SandboxPaymentReceipt & Record<string, unknown>>({
      orgId: input.orgId,
      actionKey: input.actionKey,
      kindDetail: 'payment',
      action: 'pay_invoice',
      nowIso: input.nowIso,
      payload: {
        orgId: input.orgId,
        actionKey: input.actionKey,
        invoiceNumber: input.invoiceNumber,
        amountMinor: input.amountMinor,
        currency: input.currency,
        payee: input.payee,
        payDate: input.payDate,
      },
      build: (response, statusCode) => ({
        id: input.actionKey,
        actionKey: input.actionKey,
        orgId: input.orgId,
        paymentId: str(response.paymentId, randomId('lpay')),
        invoiceNumber: input.invoiceNumber,
        amountMinor: input.amountMinor,
        currency: input.currency,
        payee: input.payee,
        payDate: input.payDate,
        status: 'paid',
        paidAt: input.nowIso,
        simulated: false,
        providerStatusCode: statusCode,
      }),
    });
  }

  async findByActionKey(orgId: string, actionKey: string): Promise<SandboxLookup | null> {
    const row = await this.ctx.store.get<DeliveryAttempt>('delivery_attempts', orgId, `action:${actionKey}`);
    if (!row || row.status !== 'delivered' || !row.result || !row.kindDetail) return null;
    switch (row.kindDetail) {
      case 'message':
        return { kind: 'message', record: row.result as unknown as SandboxMessage };
      case 'run_change':
        return { kind: 'run_change', record: row.result as unknown as SandboxRunChangeReceipt };
      case 'payment':
        return { kind: 'payment', record: row.result as unknown as SandboxPaymentReceipt };
    }
  }
}
