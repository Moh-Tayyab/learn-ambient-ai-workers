import { randomUUID } from 'node:crypto';
import { ApprovalSchema, StandingGrantSchema, ActionKeyRecordSchema, ReceiptSchema, type Approval, type StandingGrant, type ActionKeyRecord, type Receipt } from '../contracts/approvals.ts';
import type { Principal, WorkerIdentity } from '../contracts/identity.ts';
import type { Task, TaskRevision, Draft, DecisionRecord } from '../contracts/tasks.ts';
import type { RecordStore } from '../records/store.ts';
import type { ActionExecutor } from './sandbox-actions.ts';
import { authorize } from './authorize.ts';
import type { ActionName } from './roles.ts';
import { hashCanonical, randomId } from '../crypto.ts';
import { putActivity } from '../identity/activity.ts';

export type ConsequentialAction = 'send_reply' | 'change_payment_run' | 'pay_invoice';

export interface ApprovalRequestInput {
  taskId: string;
  optionId: string;
  action: ConsequentialAction;
  parameters: Record<string, unknown>;
  nowIso: string;
  ttlMinutes?: number;
}

function approvalId(actionKey: string): string {
  return `approval:${actionKey}`;
}

export function actionKeyFor(input: { orgId: string; taskId: string; revision: number; action: string; optionId: string }): string {
  return `act:${input.orgId}:${input.taskId}:r${input.revision}:${input.action}:${input.optionId}`;
}

function optionAction(kind: string): ConsequentialAction {
  if (kind === 'pay_invoice') return 'pay_invoice';
  if (kind === 'change_payment_run') return 'change_payment_run';
  return 'send_reply';
}

/** Parameters bound into the approval for an option. The draft text hash is part of the binding. */
export async function parametersForOption(args: {
  task: Task;
  revision: TaskRevision;
  optionId: string;
  draft?: Draft | null;
  nowIso: string;
}): Promise<{ action: ConsequentialAction; parameters: Record<string, unknown>; draftId?: string }> {
  const option = args.revision.options.find((o) => o.id === args.optionId);
  if (!option) throw new Error(`Option ${args.optionId} is not in the current revision.`);
  const action = optionAction(option.kind);
  const recipient = option.parameters.recipient ?? (args.draft ? args.draft.recipient : undefined);
  if (action === 'send_reply') {
    if (!args.draft) throw new Error('The chosen reply option has no draft to send.');
    const bodyHash = await hashCanonical(args.draft.body);
    return {
      action,
      draftId: args.draft.id,
      parameters: {
        optionId: option.id,
        draftId: args.draft.id,
        recipient: args.draft.recipient,
        subject: args.draft.subject,
        bodyHash,
        invoiceNumber: option.parameters.invoiceNumber ?? null,
        payDate: option.parameters.payDate ?? null,
      },
    };
  }
  if (action === 'pay_invoice') {
    return {
      action,
      parameters: {
        optionId: option.id,
        invoiceNumber: option.parameters.invoiceNumber ?? null,
        invoiceId: option.parameters.invoiceId ?? null,
        amountMinor: option.parameters.amountMinor ?? null,
        currency: option.figures.currency,
        payDate: option.parameters.payDate ?? null,
        payee: recipient ?? null,
      },
    };
  }
  return {
    action,
    parameters: {
      optionId: option.id,
      invoiceNumber: option.parameters.invoiceNumber ?? null,
      payDate: option.parameters.payDate ?? null,
      removeFromRun: option.parameters.removeFromRun ?? true,
    },
  };
}

/**
 * Creates a pending approval request for an option in the CURRENT revision.
 * It is not an approval until an owner decides it.
 */
export async function requestApproval(
  store: RecordStore,
  principal: Principal,
  input: ApprovalRequestInput,
): Promise<Approval> {
  const task = await store.get<Task>('tasks', principal.orgId, input.taskId);
  if (!task) throw new Error(`Task ${input.taskId} not found for this company.`);
  if (task.orgId !== principal.orgId) throw new Error('Task belongs to another company.');
  const revision = await store.get<TaskRevision>('task_revisions', principal.orgId, `${task.id}:r${task.revision}`);
  if (!revision) throw new Error('Current revision is missing.');
  const draft = revision.drafts.find((d) => d.id === input.parameters.draftId) ?? null;
  const parametersHash = await hashCanonical(input.parameters);
  const actionKey = actionKeyFor({ orgId: principal.orgId, taskId: task.id, revision: task.revision, action: input.action, optionId: input.optionId });
  const expiresAt = new Date(Date.parse(input.nowIso) + (input.ttlMinutes ?? 30) * 60_000).toISOString();
  const owner = (await store.listPrincipals(principal.orgId)).find((p) => p.role === 'owner');
  const approval = ApprovalSchema.parse({
    id: approvalId(actionKey),
    orgId: principal.orgId,
    taskId: task.id,
    revision: task.revision,
    revisionHash: task.latestRevisionHash,
    action: input.action,
    parameters: input.parameters,
    parametersHash,
    actionKey,
    optionId: input.optionId,
    ...(draft ? { draftId: draft.id } : {}),
    requestedBy: `worker:${principal.orgId}`,
    approverId: owner?.id ?? '',
    approverRole: 'owner',
    status: 'pending',
    expiresAt,
    createdAt: input.nowIso,
  });
  await store.put('approvals', principal.orgId, approval.id, approval);
  await store.put('receipts', principal.orgId, `audit:approval_request:${approval.id}`, {
    id: `audit:approval_request:${approval.id}`,
    orgId: principal.orgId,
    at: input.nowIso,
    actorId: principal.id,
    kind: 'approval_created' as const,
    summary: `Approval requested for ${input.action} on task ${task.id} revision ${task.revision}.`,
    taskId: task.id,
    details: { approvalId: approval.id, actionKey },
  });
  return approval;
}

export interface DecideApprovalInput {
  approvalId: string;
  decision: 'approve' | 'reject';
  note?: string;
  nowIso: string;
  /** Review time measured from opening the item. */
  reviewMs?: number;
}

export interface ExecuteResult {
  ok: boolean;
  approvalStatus: Approval['status'];
  reason: string;
  receipt?: Receipt;
  actionKey?: string;
  result?: Record<string, unknown>;
}

async function loadWorkerIdentity(store: RecordStore, orgId: string): Promise<WorkerIdentity | null> {
  return store.get<WorkerIdentity>('worker_identities', orgId, orgId);
}

/**
 * Executes an already-approved approval through the sandbox, idempotently by action key.
 * Re-checks role, revision hash, parameter hash, expiry and stop records at execution time.
 */
export async function executeApproval(
  store: RecordStore,
  sandbox: ActionExecutor,
  principal: Principal,
  approvalIdValue: string,
  nowIso: string,
): Promise<ExecuteResult> {
  const approval = await store.get<Approval>('approvals', principal.orgId, approvalIdValue);
  if (!approval) return { ok: false, approvalStatus: 'unknown', reason: 'Approval not found for this company.' };

  const task = await store.get<Task>('tasks', principal.orgId, approval.taskId);
  if (!task) return { ok: false, approvalStatus: approval.status, reason: 'Task not found.' };

  const recomputedParametersHash = await hashCanonical(approval.parameters);
  if (recomputedParametersHash !== approval.parametersHash) {
    const blocked: Approval = { ...approval, status: 'blocked', reason: 'Approval parameters no longer match their hash.' };
    await store.put('approvals', principal.orgId, approval.id, blocked);
    return { ok: false, approvalStatus: blocked.status, reason: blocked.reason! };
  }

  // Repeating an already-executed action returns the original receipt and never re-runs it.
  const priorKey = await store.get<ActionKeyRecord>('action_keys', principal.orgId, approval.actionKey);
  if (priorKey?.status === 'executed' && priorKey.receiptId) {
    const priorReceipt = await store.get<Receipt>('receipts', principal.orgId, priorKey.receiptId);
    if (priorReceipt) {
      return {
        ok: true,
        approvalStatus: 'executed',
        reason: 'Already executed for this action key; returning the original receipt.',
        receipt: priorReceipt,
        actionKey: approval.actionKey,
        result: priorReceipt.result,
      };
    }
  }

  if (approval.status !== 'approved') {
    return { ok: false, approvalStatus: approval.status, reason: `Approval status is ${approval.status}; nothing is executed.` };
  }

  // Stale if the task moved to a newer revision or the revision hash changed.
  if (task.revision !== approval.revision || task.latestRevisionHash !== approval.revisionHash) {
    const stale: Approval = { ...approval, status: 'stale', reason: 'A newer source changed the decision after this approval was given.' };
    await store.put('approvals', principal.orgId, approval.id, stale);
    return { ok: false, approvalStatus: 'stale', reason: stale.reason! };
  }
  if (Date.parse(nowIso) > Date.parse(approval.expiresAt)) {
    const expired: Approval = { ...approval, status: 'expired', reason: 'Approval expired before execution.' };
    await store.put('approvals', principal.orgId, approval.id, expired);
    return { ok: false, approvalStatus: 'expired', reason: expired.reason! };
  }

  // Stops survive restarts and are re-checked at execution.
  const stops = await store.list<{ active: boolean; kind: string; reason: string }>('stops', principal.orgId);
  const stop = stops.find((s) => s.active && (s.kind === 'removed_approver' || s.kind === 'owner_stop'));
  if (stop) {
    const blocked: Approval = { ...approval, status: 'blocked', reason: `Blocked by ${stop.kind}: ${stop.reason}` };
    await store.put('approvals', principal.orgId, approval.id, blocked);
    return { ok: false, approvalStatus: 'blocked', reason: blocked.reason! };
  }

  const decision = authorize({
    principal,
    dutyId: task.dutyId,
    action: approval.action as ActionName,
    revisionHash: task.latestRevisionHash,
    approval: { ...approval, approverId: approval.approverId || principal.id },
    nowIso,
    expectedTaskId: task.id,
  });
  if (!decision.allowed) {
    return { ok: false, approvalStatus: approval.status, reason: decision.reason };
  }

  // Idempotency: an action key runs once. Resolve an uncertain prior outcome by reading the sandbox.
  const existingKey = await store.get<ActionKeyRecord>('action_keys', principal.orgId, approval.actionKey);
  if (existingKey?.status === 'executed' && existingKey.receiptId) {
    const receipt = await store.get<Receipt>('receipts', principal.orgId, existingKey.receiptId);
    if (receipt) return { ok: true, approvalStatus: 'executed', reason: 'Already executed for this action key; returning the original receipt.', receipt, actionKey: approval.actionKey, result: receipt.result };
  }
  if (existingKey && (existingKey.status === 'unknown' || existingKey.status === 'reserved')) {
    const lookup = await sandbox.findByActionKey(principal.orgId, approval.actionKey);
    if (!lookup) {
      return {
        ok: false,
        approvalStatus: approval.status,
        reason: existingKey.status === 'unknown'
          ? 'The earlier attempt has an unknown outcome and the sandbox has no record. Not retrying blindly; a person must check.'
          : 'An earlier attempt reserved this action key and did not finish; a person must check.',
        actionKey: approval.actionKey,
      };
    }
    // We know the effect happened; record the receipt and finish.
    const receipt = await finishReceipt(store, principal, sandbox, approval, task, lookup.kind, lookup.record as unknown as Record<string, unknown>, nowIso);
    return { ok: true, approvalStatus: 'executed', reason: 'Resolved an uncertain outcome from the action record without retrying.', receipt, actionKey: approval.actionKey, result: receipt.result };
  }

  // Reserve the action key before touching the sandbox.
  const reservation: ActionKeyRecord = ActionKeyRecordSchema.parse({
    orgId: principal.orgId,
    actionKey: approval.actionKey,
    taskId: task.id,
    parametersHash: approval.parametersHash,
    status: 'reserved',
    createdAt: nowIso,
  });
  await store.put('action_keys', principal.orgId, approval.actionKey, reservation);

  const identity = await loadWorkerIdentity(store, principal.orgId);
  let kind: 'message' | 'run_change' | 'payment';
  let record: Record<string, unknown>;
  try {
    if (approval.action === 'send_reply') {
      const p = approval.parameters as { recipient: { name: string; email: string }; subject: string; body?: string; draftId?: string };
      const draft = p.draftId ? await store.get<Draft>('drafts', principal.orgId, p.draftId) : null;
      if (!draft) {
        await store.put('action_keys', principal.orgId, approval.actionKey, { ...reservation, status: 'failed' });
        return { ok: false, approvalStatus: approval.status, reason: 'The approved draft is missing; nothing was sent.', actionKey: approval.actionKey };
      }
      const sent = await sandbox.sendReply({
        orgId: principal.orgId,
        actionKey: approval.actionKey,
        from: identity?.email ?? `worker@${principal.orgId.replace(/^org_/, '')}.example.com`,
        to: p.recipient,
        subject: p.subject,
        body: draft.body,
        nowIso,
      });
      kind = 'message';
      record = sent as unknown as Record<string, unknown>;
      await store.put('drafts', principal.orgId, draft.id, { ...draft, status: 'sent', updatedAt: nowIso });
    } else if (approval.action === 'pay_invoice') {
      const p = approval.parameters as { invoiceNumber: string; amountMinor: number; currency: string; payDate: string; payee: { name: string; email: string } };
      const paid = await sandbox.payInvoice({
        orgId: principal.orgId,
        actionKey: approval.actionKey,
        invoiceNumber: p.invoiceNumber,
        amountMinor: p.amountMinor,
        currency: p.currency,
        payee: p.payee,
        payDate: p.payDate,
        nowIso,
      });
      kind = 'payment';
      record = paid as unknown as Record<string, unknown>;
    } else {
      const p = approval.parameters as { invoiceNumber: string; payDate?: string };
      const runId = `PR-${p.payDate ?? 'approved-run'}`;
      const changed = await sandbox.changePaymentRun({
        orgId: principal.orgId,
        actionKey: approval.actionKey,
        runId,
        invoiceNumber: p.invoiceNumber,
        nowIso,
      });
      kind = 'run_change';
      record = changed as unknown as Record<string, unknown>;
    }
  } catch (error) {
    const uncertain = error instanceof Error && (error as { uncertain?: boolean }).uncertain === true;
    const failed: ActionKeyRecord = { ...reservation, status: uncertain ? 'unknown' : 'failed' };
    await store.put('action_keys', principal.orgId, approval.actionKey, failed);
    return {
      ok: false,
      approvalStatus: approval.status,
      reason: uncertain
        ? `Action outcome is unknown (${error instanceof Error ? error.message : String(error)}); not retrying blindly, a person must check.`
        : `Action failed before a confirmed result: ${error instanceof Error ? error.message : String(error)}`,
      actionKey: approval.actionKey,
    };
  }

  const receipt = await finishReceipt(store, principal, sandbox, approval, task, kind, record, nowIso);
  const modeLabel = sandbox.mode === 'live' ? 'live' : 'sandbox';
  return { ok: true, approvalStatus: 'executed', reason: `Approved action executed in ${modeLabel} mode once.`, receipt, actionKey: approval.actionKey, result: receipt.result };
}

async function finishReceipt(
  store: RecordStore,
  principal: Principal,
  sandbox: ActionExecutor,
  approval: Approval,
  task: Task,
  kind: 'message' | 'run_change' | 'payment',
  record: Record<string, unknown>,
  nowIso: string,
): Promise<Receipt> {
  const modeLabel = sandbox.mode === 'live' ? 'live' : 'sandbox';
  const receiptId = `receipt:${approval.actionKey}`;
  const receipt: Receipt = ReceiptSchema.parse({
    id: receiptId,
    orgId: principal.orgId,
    actionKey: approval.actionKey,
    taskId: task.id,
    action: approval.action,
    status: 'executed',
    revisionHash: approval.revisionHash,
    result: { kind, ...record },
    executedAt: nowIso,
  });
  const actionKey: ActionKeyRecord = ActionKeyRecordSchema.parse({
    orgId: principal.orgId,
    actionKey: approval.actionKey,
    taskId: task.id,
    parametersHash: approval.parametersHash,
    status: 'executed',
    receiptId,
    createdAt: approval.createdAt,
  });
  const tx = store.transaction(principal.orgId);
  tx.put('receipts', receipt.id, receipt);
  tx.put('action_keys', approval.actionKey, actionKey);
  tx.put('approvals', approval.id, { ...approval, status: 'executed', executedAt: nowIso });
  tx.put('tasks', task.id, { ...task, status: 'done', updatedAt: nowIso, nextDecision: undefined, summary: `Executed in ${modeLabel} mode: ${approval.action.replace(/_/g, ' ')} for option ${approval.optionId ?? ''}.` });
  tx.put('decisions', `decision:${approval.actionKey}`, {
    orgId: principal.orgId,
    taskId: task.id,
    revision: task.revision,
    at: nowIso,
    decision: 'approved',
    actorId: principal.id,
    optionId: approval.optionId,
    draftId: approval.draftId,
    note: `Executed in ${modeLabel} mode via ${approval.action}.`,
  } satisfies DecisionRecord);
  putActivity(tx, {
    orgId: principal.orgId,
    at: nowIso,
    actorId: principal.id,
    kind: 'action_executed',
    summary: `${modeLabel === 'live' ? 'Live' : 'Sandbox'} ${approval.action.replace(/_/g, ' ')} executed once (receipt ${receipt.id}).`,
    taskId: task.id,
    details: { approvalId: approval.id, actionKey: approval.actionKey, receiptId: receipt.id, kind },
  });
  await tx.commit();
  return receipt;
}

/**
 * Owner decides an approval. Approve executes through the sandbox bound to the exact revision;
 * reject records the decision and closes the task. A stale or expired approval never executes.
 */
export async function decideApproval(
  store: RecordStore,
  sandbox: ActionExecutor,
  principal: Principal,
  input: DecideApprovalInput,
): Promise<ExecuteResult> {
  const approval = await store.get<Approval>('approvals', principal.orgId, input.approvalId);
  if (!approval) return { ok: false, approvalStatus: 'unknown', reason: 'Approval not found for this company.' };
  if (principal.role !== 'owner') {
    return { ok: false, approvalStatus: approval.status, reason: 'Only the owner may approve or reject a decision.' };
  }
  if (approval.status !== 'pending') {
    return { ok: false, approvalStatus: approval.status, reason: `Approval is already ${approval.status}.` };
  }
  const task = await store.get<Task>('tasks', principal.orgId, approval.taskId);
  if (!task) return { ok: false, approvalStatus: approval.status, reason: 'Task not found.' };

  if (task.revision !== approval.revision || task.latestRevisionHash !== approval.revisionHash) {
    const stale: Approval = { ...approval, status: 'stale', decidedAt: input.nowIso, reason: 'The task changed after this approval was requested.' };
    await store.put('approvals', principal.orgId, approval.id, stale);
    return { ok: false, approvalStatus: 'stale', reason: stale.reason! };
  }
  if (Date.parse(input.nowIso) > Date.parse(approval.expiresAt)) {
    const expired: Approval = { ...approval, status: 'expired', decidedAt: input.nowIso, reason: 'Approval request expired.' };
    await store.put('approvals', principal.orgId, approval.id, expired);
    return { ok: false, approvalStatus: 'expired', reason: expired.reason! };
  }

  if (input.decision === 'reject') {
    const rejected: Approval = {
      ...approval,
      status: 'rejected',
      approverId: principal.id,
      approverRole: principal.role,
      decidedAt: input.nowIso,
      reason: input.note ?? 'Rejected by owner.',
    };
    await store.put('approvals', principal.orgId, approval.id, rejected);
    const tx = store.transaction(principal.orgId);
    tx.put('decisions', `decision:${approval.id}:reject:${input.nowIso}`, {
      orgId: principal.orgId,
      taskId: task.id,
      revision: task.revision,
      at: input.nowIso,
      decision: 'rejected',
      actorId: principal.id,
      optionId: approval.optionId,
      draftId: approval.draftId,
      note: input.note,
      ...(input.reviewMs !== undefined ? { reviewMs: input.reviewMs } : {}),
    } satisfies DecisionRecord);
    tx.put('tasks', task.id, { ...task, status: 'done', updatedAt: input.nowIso, summary: 'Owner rejected the options; nothing was sent or paid.', nextDecision: undefined });
    putActivity(tx, {
      orgId: principal.orgId,
      at: input.nowIso,
      actorId: principal.id,
      kind: 'action_blocked',
      summary: `Owner rejected option ${approval.optionId ?? ''}; nothing was sent or paid.`,
      taskId: task.id,
      details: { approvalId: approval.id },
    });
    await tx.commit();
    return { ok: true, approvalStatus: 'rejected', reason: 'Rejected by owner; nothing was executed.' };
  }

  const approved: Approval = {
    ...approval,
    status: 'approved',
    approverId: principal.id,
    approverRole: principal.role,
    decidedAt: input.nowIso,
  };
  await store.put('approvals', principal.orgId, approval.id, approved);

  // Record the owner decision; review time is kept when the item was opened first.
  if (input.reviewMs !== undefined) {
    const decisionRecord: DecisionRecord = {
      orgId: principal.orgId,
      taskId: task.id,
      revision: task.revision,
      at: input.nowIso,
      decision: 'approved',
      actorId: principal.id,
      optionId: approval.optionId,
      draftId: approval.draftId,
      note: input.note,
      reviewMs: input.reviewMs,
    };
    await store.put('decisions', principal.orgId, `decision:open:${approval.id}`, decisionRecord);
  }

  return executeApproval(store, sandbox, { ...principal, orgId: principal.orgId }, approval.id, input.nowIso);
}

/**
 * One-call owner approval from the inbox: builds parameters for the option, creates the
 * approval bound to the current revision hash, approves it as the signed-in owner and
 * executes it in the sandbox.
 */
export async function approveOptionInRevision(
  store: RecordStore,
  sandbox: ActionExecutor,
  principal: Principal,
  input: { taskId: string; optionId: string; nowIso: string; ttlMinutes?: number; note?: string; reviewMs?: number },
): Promise<ExecuteResult> {
  if (principal.role !== 'owner') {
    return { ok: false, approvalStatus: 'blocked', reason: 'Only the owner can approve an option.' };
  }
  const task = await store.get<Task>('tasks', principal.orgId, input.taskId);
  if (!task) return { ok: false, approvalStatus: 'unknown', reason: 'Task not found.' };
  const revision = await store.get<TaskRevision>('task_revisions', principal.orgId, `${task.id}:r${task.revision}`);
  if (!revision) return { ok: false, approvalStatus: 'unknown', reason: 'Revision not found.' };
  const option = revision.options.find((o) => o.id === input.optionId);
  if (!option) return { ok: false, approvalStatus: 'blocked', reason: `Option ${input.optionId} is not in the current revision.` };
  const draft = option.draftId ? revision.drafts.find((d) => d.id === option.draftId) ?? null : null;
  const built = await parametersForOption({ task, revision, optionId: input.optionId, draft, nowIso: input.nowIso });
  const approval = await requestApproval(store, principal, {
    taskId: task.id,
    optionId: option.id,
    action: built.action,
    parameters: built.parameters,
    nowIso: input.nowIso,
    ttlMinutes: input.ttlMinutes ?? 30,
  });
  return decideApproval(store, sandbox, principal, {
    approvalId: approval.id,
    decision: 'approve',
    note: input.note,
    nowIso: input.nowIso,
    reviewMs: input.reviewMs,
  });
}

/** Owner edits a draft. Editing creates a new revision with a new hash, so prior approvals go stale. */
export async function editDraftByOwner(
  store: RecordStore,
  principal: Principal,
  input: { taskId: string; draftId: string; subject: string; body: string; nowIso: string },
): Promise<{ ok: boolean; reason: string; revision?: TaskRevision }> {
  const task = await store.get<Task>('tasks', principal.orgId, input.taskId);
  if (!task) return { ok: false, reason: 'Task not found.' };
  const revision = await store.get<TaskRevision>('task_revisions', principal.orgId, `${task.id}:r${task.revision}`);
  if (!revision) return { ok: false, reason: 'Revision not found.' };
  const draft = revision.drafts.find((d) => d.id === input.draftId);
  if (!draft) return { ok: false, reason: 'Draft not found in the current revision.' };
  const decision = authorize({ principal, dutyId: task.dutyId, action: 'edit_draft', nowIso: input.nowIso });
  if (!decision.allowed) return { ok: false, reason: decision.reason };

  const newRevisionNumber = task.revision + 1;
  const editedDraft: Draft = { ...draft, subject: input.subject, body: input.body, revision: newRevisionNumber, updatedAt: input.nowIso };
  const newDrafts = revision.drafts.map((d) => (d.id === input.draftId ? editedDraft : { ...d, revision: newRevisionNumber, updatedAt: input.nowIso }));
  const newOptions = revision.options.map((o) => {
    if (o.draftId !== input.draftId) return o;
    return { ...o, parameters: { ...o.parameters, subject: input.subject } };
  });
  const base = {
    ...revision,
    revision: newRevisionNumber,
    createdAt: input.nowIso,
    drafts: newDrafts,
    options: newOptions,
    provider: revision.provider,
    modelId: revision.modelId,
  };
  const { revisionHash: _oldHash, ...hashable } = base;
  void _oldHash;
  const revisionHash = await hashCanonical(hashable);
  const newRevision: TaskRevision = { ...base, revisionHash };
  const updatedTask: Task = { ...task, revision: newRevisionNumber, latestRevisionHash: revisionHash, updatedAt: input.nowIso };

  const approvals = await store.list<Approval>('approvals', principal.orgId);
  const tx = store.transaction(principal.orgId);
  tx.put('task_revisions', `${task.id}:r${newRevisionNumber}`, newRevision);
  tx.put('tasks', task.id, updatedTask);
  for (const d of newDrafts) tx.put('drafts', d.id, d);
  for (const approval of approvals) {
    if (approval.taskId === task.id && approval.revision < newRevisionNumber && (approval.status === 'pending' || approval.status === 'approved')) {
      tx.put('approvals', approval.id, { ...approval, status: 'stale', reason: `Draft edited; superseded by revision ${newRevisionNumber}.` });
    }
  }
  tx.put('decisions', `decision:edit:${task.id}:r${newRevisionNumber}`, {
    orgId: principal.orgId,
    taskId: task.id,
    revision: newRevisionNumber,
    at: input.nowIso,
    decision: 'edited',
    actorId: principal.id,
    draftId: input.draftId,
    note: 'Owner edited the draft; revision hash changed and prior approvals are stale.',
  } satisfies DecisionRecord);
  putActivity(tx, {
    orgId: principal.orgId,
    at: input.nowIso,
    actorId: principal.id,
    kind: 'duty_changed',
    summary: `Owner edited draft ${input.draftId}; revision ${newRevisionNumber} created.`,
    taskId: task.id,
    details: { draftId: input.draftId, revision: newRevisionNumber },
  });
  await tx.commit();
  return { ok: true, reason: `Draft saved; revision ${newRevisionNumber} created and prior approvals are stale.`, revision: newRevision };
}

export async function createStandingGrant(
  store: RecordStore,
  principal: Principal,
  input: { dutyId: string; action: ConsequentialAction; scopeDescription: string; expiresAt?: string; nowIso: string },
): Promise<{ ok: boolean; reason: string; grant?: StandingGrant }> {
  const decision = authorize({ principal, dutyId: input.dutyId, action: 'manage_grants', nowIso: input.nowIso });
  if (!decision.allowed) return { ok: false, reason: decision.reason };
  // A standing grant is never allowed for payments or payment-run changes; see authorize().
  if (input.action !== 'send_reply' || input.dutyId !== 'chase-missing') {
    return { ok: false, reason: 'Standing grants are only accepted for narrow supplier reminders on chase-missing, never for payments or run changes.' };
  }
  const grant = StandingGrantSchema.parse({
    id: `grant:${principal.orgId}:${input.dutyId}:${input.action}`,
    orgId: principal.orgId,
    dutyId: input.dutyId,
    action: input.action,
    scopeDescription: input.scopeDescription,
    grantedBy: principal.id,
    grantedAt: input.nowIso,
    ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
  });
  await store.put('standing_grants', principal.orgId, grant.id, grant);
  return { ok: true, reason: 'Standing grant recorded.', grant };
}

export async function revokeStandingGrant(
  store: RecordStore,
  principal: Principal,
  grantId: string,
  nowIso: string,
): Promise<{ ok: boolean; reason: string }> {
  const grant = await store.get<StandingGrant>('standing_grants', principal.orgId, grantId);
  if (!grant) return { ok: false, reason: 'Standing grant not found for this company.' };
  if (principal.role !== 'owner') return { ok: false, reason: 'Only the owner may revoke a standing grant.' };
  await store.put('standing_grants', principal.orgId, grantId, { ...grant, revokedAt: nowIso });
  return { ok: true, reason: 'Standing grant revoked.' };
}

/** Build a unique action key when testing action-key idempotency outside an approval flow. */
export function newActionKey(prefix = 'act'): string {
  return `${prefix}:${randomId('key')}:${randomUUID().slice(0, 8)}`;
}
