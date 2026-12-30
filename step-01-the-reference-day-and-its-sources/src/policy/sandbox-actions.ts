import type { RecordStore } from '../records/store.ts';
import { randomId, sha256Hex } from '../crypto.ts';

/**
 * Sandbox actions: send a reply, change the payment run, pay an invoice.
 * Nothing here touches real money or a real mailbox. Every action is idempotent by action key:
 * calling it twice returns the same receipt and performs the effect once.
 *
 * This module is the ONLY place that writes the sandbox_* tables; the architecture check
 * proves that no route or duty calls a sandbox action except through src/policy/approvals.ts.
 */

export interface SandboxMessage {
  id: string;
  actionKey: string;
  orgId: string;
  messageId: string;
  from: string;
  to: { name: string; email: string };
  subject: string;
  body: string;
  bodyHash: string;
  sentAt: string;
  simulated: boolean;
}

export interface SandboxRunChangeReceipt {
  id: string;
  actionKey: string;
  orgId: string;
  runId: string;
  invoiceNumber: string;
  removed: boolean;
  alreadyRemoved: boolean;
  remainingInvoiceNumbers: string[];
  changedAt: string;
  simulated: boolean;
}

export interface SandboxPaymentReceipt {
  id: string;
  actionKey: string;
  orgId: string;
  paymentId: string;
  invoiceNumber: string;
  amountMinor: number;
  currency: string;
  payee: { name: string; email: string };
  payDate: string;
  status: 'sandbox_paid' | 'paid';
  paidAt: string;
  simulated: boolean;
}

export interface SandboxRunState {
  runId: string;
  invoiceNumbers: string[];
  removedInvoiceNumbers: string[];
  updatedAt: string;
}

export interface SandboxSendInput {
  orgId: string;
  actionKey: string;
  from: string;
  to: { name: string; email: string };
  subject: string;
  body: string;
  nowIso: string;
}

export interface SandboxRunChangeInput {
  orgId: string;
  actionKey: string;
  runId: string;
  invoiceNumber: string;
  nowIso: string;
}

export interface SandboxPayInput {
  orgId: string;
  actionKey: string;
  invoiceNumber: string;
  amountMinor: number;
  currency: string;
  payee: { name: string; email: string };
  payDate: string;
  nowIso: string;
}

export interface SandboxActions {
  sendReply(input: SandboxSendInput): Promise<SandboxMessage>;
  changePaymentRun(input: SandboxRunChangeInput): Promise<SandboxRunChangeReceipt>;
  payInvoice(input: SandboxPayInput): Promise<SandboxPaymentReceipt>;
}

export type SandboxLookup =
  | { kind: 'message'; record: SandboxMessage }
  | { kind: 'run_change'; record: SandboxRunChangeReceipt }
  | { kind: 'payment'; record: SandboxPaymentReceipt };

/**
 * Consequential action executor chosen per tenant: the sandbox in development/default mode,
 * or a live signed webhook executor when tenant delivery is explicitly configured live.
 * Approvals is the only caller of the side-effecting methods in either mode.
 */
export interface ActionExecutor extends SandboxActions {
  readonly mode: 'sandbox' | 'live';
  findByActionKey(orgId: string, actionKey: string): Promise<SandboxLookup | null>;
}

export class Sandbox implements ActionExecutor {
  readonly mode = 'sandbox' as const;
  private readonly store: RecordStore;
  constructor(store: RecordStore) {
    this.store = store;
  }

  private stateId(runId: string): string {
    return `state:${runId}`;
  }

  private receiptId(actionKey: string): string {
    return `receipt:${actionKey}`;
  }

  /** Seed the sandbox's copy of the approved payment run. Idempotent. */
  async seedPaymentRun(orgId: string, input: { runId: string; invoiceNumbers: string[]; nowIso: string }): Promise<SandboxRunState> {
    const existing = await this.store.get<SandboxRunState>('sandbox_payment_runs', orgId, this.stateId(input.runId));
    if (existing) return existing;
    const state: SandboxRunState = {
      runId: input.runId,
      invoiceNumbers: [...input.invoiceNumbers],
      removedInvoiceNumbers: [],
      updatedAt: input.nowIso,
    };
    await this.store.put('sandbox_payment_runs', orgId, this.stateId(input.runId), state);
    return state;
  }

  async readPaymentRun(orgId: string, runId: string): Promise<SandboxRunState | null> {
    return this.store.get<SandboxRunState>('sandbox_payment_runs', orgId, this.stateId(runId));
  }

  async listMessages(orgId: string): Promise<SandboxMessage[]> {
    return this.store.list<SandboxMessage>('sandbox_messages', orgId);
  }

  async listReceipts(orgId: string): Promise<SandboxRunChangeReceipt[]> {
    const rows = await this.store.list<SandboxRunChangeReceipt & { id: string }>('sandbox_payment_runs', orgId);
    return rows.filter((r) => r.id.startsWith('receipt:'));
  }

  async listPayments(orgId: string): Promise<SandboxPaymentReceipt[]> {
    return this.store.list<SandboxPaymentReceipt>('sandbox_payments', orgId);
  }

  async sendReply(input: SandboxSendInput): Promise<SandboxMessage> {
    const existing = await this.store.get<SandboxMessage>('sandbox_messages', input.orgId, input.actionKey);
    if (existing) return existing;
    const message: SandboxMessage = {
      id: input.actionKey,
      actionKey: input.actionKey,
      orgId: input.orgId,
      messageId: randomId('smsg'),
      from: input.from,
      to: input.to,
      subject: input.subject,
      body: input.body,
      bodyHash: await sha256Hex(input.body),
      sentAt: input.nowIso,
      simulated: true,
    };
    await this.store.put('sandbox_messages', input.orgId, input.actionKey, message);
    return message;
  }

  async changePaymentRun(input: SandboxRunChangeInput): Promise<SandboxRunChangeReceipt> {
    const existing = await this.store.get<SandboxRunChangeReceipt>(
      'sandbox_payment_runs',
      input.orgId,
      this.receiptId(input.actionKey),
    );
    if (existing) return existing;
    const state = (await this.readPaymentRun(input.orgId, input.runId)) ?? {
      runId: input.runId,
      invoiceNumbers: [input.invoiceNumber],
      removedInvoiceNumbers: [],
      updatedAt: input.nowIso,
    };
    const alreadyRemoved = state.removedInvoiceNumbers.includes(input.invoiceNumber);
    const removedInvoiceNumbers = alreadyRemoved
      ? state.removedInvoiceNumbers
      : [...state.removedInvoiceNumbers, input.invoiceNumber];
    const nextState: SandboxRunState = {
      ...state,
      removedInvoiceNumbers,
      updatedAt: input.nowIso,
    };
    const remainingInvoiceNumbers = state.invoiceNumbers.filter((inv) => !removedInvoiceNumbers.includes(inv));
    const receipt: SandboxRunChangeReceipt = {
      id: input.actionKey,
      actionKey: input.actionKey,
      orgId: input.orgId,
      runId: input.runId,
      invoiceNumber: input.invoiceNumber,
      removed: true,
      alreadyRemoved,
      remainingInvoiceNumbers,
      changedAt: input.nowIso,
      simulated: true,
    };
    await this.store.put('sandbox_payment_runs', input.orgId, this.stateId(input.runId), nextState);
    await this.store.put('sandbox_payment_runs', input.orgId, this.receiptId(input.actionKey), receipt);
    return receipt;
  }

  async payInvoice(input: SandboxPayInput): Promise<SandboxPaymentReceipt> {
    const existing = await this.store.get<SandboxPaymentReceipt>('sandbox_payments', input.orgId, input.actionKey);
    if (existing) return existing;
    const receipt: SandboxPaymentReceipt = {
      id: input.actionKey,
      actionKey: input.actionKey,
      orgId: input.orgId,
      paymentId: randomId('spay'),
      invoiceNumber: input.invoiceNumber,
      amountMinor: input.amountMinor,
      currency: input.currency,
      payee: input.payee,
      payDate: input.payDate,
      status: 'sandbox_paid',
      paidAt: input.nowIso,
      simulated: true,
    };
    await this.store.put('sandbox_payments', input.orgId, input.actionKey, receipt);
    return receipt;
  }

  /** Resolve an unknown result by reading the sandbox instead of retrying blindly. */
  async findByActionKey(orgId: string, actionKey: string): Promise<SandboxLookup | null> {
    const message = await this.store.get<SandboxMessage>('sandbox_messages', orgId, actionKey);
    if (message) return { kind: 'message', record: message };
    const runChange = await this.store.get<SandboxRunChangeReceipt>('sandbox_payment_runs', orgId, this.receiptId(actionKey));
    if (runChange) return { kind: 'run_change', record: runChange };
    const payment = await this.store.get<SandboxPaymentReceipt>('sandbox_payments', orgId, actionKey);
    if (payment) return { kind: 'payment', record: payment };
    return null;
  }
}
