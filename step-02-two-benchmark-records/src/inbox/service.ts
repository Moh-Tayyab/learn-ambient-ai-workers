import type { Approval } from '../contracts/approvals.ts';
import type { Role } from '../contracts/common.ts';
import type { FixtureCalendarEntry } from '../contracts/fixtures.ts';
import type { ActivityRecord, MemoryRule, Principal } from '../contracts/identity.ts';
import type { Brief, DecisionRecord, Draft, Notification, Option, RejectedOption, Task, TaskRevision } from '../contracts/tasks.ts';
import { canViewDraft, canViewPrivateCalendar } from '../policy/authorize.ts';
import {
  approveOptionInRevision,
  decideApproval,
  editDraftByOwner,
  parametersForOption,
  requestApproval,
  type ExecuteResult,
} from '../policy/approvals.ts';
import type { ActionExecutor } from '../policy/sandbox-actions.ts';
import { addMemoryRule, deleteMemoryRule } from '../policy/memory.ts';
import type { RecordStore } from '../records/store.ts';
import type { TenantSources } from '../sources/sources.ts';
import type { WorkerEngine } from '../duties/engine.ts';
import { putActivity } from '../identity/activity.ts';

export type WorkState = 'running' | 'waiting' | 'done' | 'blocked';

export interface InboxCalendarView {
  sourceId: string;
  title: string;
  start: string;
  end: string;
  private: boolean;
}

export interface InboxSourceView {
  id: string;
  kind: 'mail' | 'bank' | 'document' | 'calendar' | 'computation';
  label: string;
}

export interface InboxTaskView {
  kind: 'task';
  id: string;
  state: WorkState;
  status: Task['status'];
  title: string;
  dutyId: string;
  revision: number;
  latestRevisionHash: string;
  updatedAt: string;
  createdAt: string;
  headline: string;
  ownerMessage: string;
  summary: string;
  flags: string[];
  nextDecision?: string;
  options: Option[];
  withdrawnOptions: RejectedOption[];
  rejectedOptions: RejectedOption[];
  drafts: Draft[];
  notifications: Notification[];
  approvals: Approval[];
  decisions: DecisionRecord[];
  history: ActivityRecord[];
  sources: InboxSourceView[];
  capabilities: {
    approve: boolean;
    reject: boolean;
    editDraft: boolean;
    pauseDuty: boolean;
    disconnectSource: boolean;
  };
}

export interface InboxBriefView {
  kind: 'brief';
  id: string;
  state: WorkState;
  at: string;
  body: string;
  sourceIds: string[];
  notification: false;
}

export type InboxItem = InboxTaskView | InboxBriefView;

export interface InboxModel {
  orgId: string;
  /** Role view: viewer / accountant / owner; computed from the verified principal only. */
  role: Role;
  principal: { id: string; name: string; email: string };
  generatedAt: string;
  counts: Record<WorkState, number>;
  items: InboxItem[];
  briefs: InboxBriefView[];
  tasks: InboxTaskView[];
  calendar: InboxCalendarView[];
  notifications: Notification[];
  memoryRules: MemoryRule[];
  pendingApprovals: Approval[];
  privateCalendarIncluded: boolean;
}

function taskState(status: Task['status']): WorkState {
  switch (status) {
    case 'running':
      return 'running';
    case 'waiting_for_approval':
    case 'waiting':
    case 'paused':
      return 'waiting';
    case 'blocked':
      return 'blocked';
    case 'done':
    case 'cancelled':
    default:
      return 'done';
  }
}

function sourceKind(id: string): InboxSourceView['kind'] {
  if (id.startsWith('mail_')) return 'mail';
  if (id.startsWith('txn_') || id.startsWith('bank_')) return 'bank';
  if (id.startsWith('doc_')) return 'document';
  if (id.startsWith('cal_')) return 'calendar';
  return 'computation';
}

function sourceIdsFromRevision(revision: TaskRevision | null): string[] {
  if (!revision) return [];
  return [...new Set([...revision.sourceIds, revision.triggerSourceId])];
}

/**
 * Builds the role-filtered inbox for the verified principal. The tenant is the principal's
 * orgId; no caller-supplied org id is accepted anywhere in this module.
 */
export async function getInboxModel(
  store: RecordStore,
  principal: Principal,
  nowIso: string,
  sources?: TenantSources,
): Promise<InboxModel> {
  const orgId = principal.orgId;
  const [tasks, briefs, notifications, approvals, decisions, activity, memoryRules, drafts] = await Promise.all([
    store.list<Task>('tasks', orgId),
    store.list<Brief>('briefs', orgId),
    store.list<Notification>('notifications', orgId),
    store.list<Approval>('approvals', orgId),
    store.list<DecisionRecord>('decisions', orgId),
    store.list<ActivityRecord>('activity', orgId),
    store.list<MemoryRule>('memory_rules', orgId),
    store.list<Draft>('drafts', orgId),
  ]);

  const showDrafts = canViewDraft(principal.role);
  const showPrivate = canViewPrivateCalendar(principal.role);
  const owner = principal.role === 'owner';

  const taskViews: InboxTaskView[] = [];
  for (const task of tasks) {
    const revision = await store.get<TaskRevision>('task_revisions', orgId, `${task.id}:r${task.revision}`);
    const taskApprovals = approvals.filter((a) => a.taskId === task.id);
    const taskDecisions = decisions.filter((d) => d.taskId === task.id);
    const taskDrafts = showDrafts ? (revision?.drafts ?? []) : [];
    const savedDrafts = showDrafts ? drafts.filter((d) => d.taskId === task.id && d.status !== 'discarded') : [];
    const mergedDrafts = [...new Map([...taskDrafts, ...savedDrafts].map((d) => [d.id, d])).values()];
    const sourceIds = sourceIdsFromRevision(revision ?? null);
    const view: InboxTaskView = {
      kind: 'task',
      id: task.id,
      state: taskState(task.status),
      status: task.status,
      title: task.title,
      dutyId: task.dutyId,
      revision: task.revision,
      latestRevisionHash: task.latestRevisionHash,
      updatedAt: task.updatedAt,
      createdAt: task.createdAt,
      headline: revision?.headline ?? task.title,
      ownerMessage: revision?.ownerMessage ?? task.summary,
      summary: task.summary,
      flags: task.flags,
      ...(task.nextDecision ? { nextDecision: task.nextDecision } : {}),
      options: revision?.options ?? [],
      withdrawnOptions: revision?.withdrawnOptions ?? [],
      rejectedOptions: revision?.rejectedOptions ?? [],
      drafts: mergedDrafts,
      notifications: notifications.filter((n) => n.taskId === task.id),
      approvals: taskApprovals,
      decisions: taskDecisions,
      history: activity.filter((a) => a.taskId === task.id),
      sources: sourceIds.map((id) => ({ id, kind: sourceKind(id), label: id })),
      capabilities: {
        approve: owner && task.status === 'waiting_for_approval',
        reject: owner && task.status === 'waiting_for_approval',
        editDraft: owner && mergedDrafts.length > 0,
        pauseDuty: owner,
        disconnectSource: owner,
      },
    };
    taskViews.push(view);
  }

  const briefViews: InboxBriefView[] = briefs
    .slice()
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((brief) => ({
      kind: 'brief',
      id: brief.id,
      state: 'done',
      at: brief.at,
      body: brief.body,
      sourceIds: brief.sourceIds,
      notification: false,
    }));

  const items: InboxItem[] = [
    ...taskViews.sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt)),
    ...briefViews,
  ];

  const counts: Record<WorkState, number> = { running: 0, waiting: 0, done: 0, blocked: 0 };
  for (const item of items) counts[item.state] += 1;

  // Calendar: private entries are only ever included for the owner. Accountant and viewer
  // never receive private titles, even if they are in the fixture calendar.
  let calendar: InboxCalendarView[] = [];
  if (sources) {
    const entries: FixtureCalendarEntry[] = sources.at(nowIso).calendarList({ includePrivate: showPrivate });
    calendar = entries.map((entry) => ({
      sourceId: entry.sourceId,
      title: entry.title,
      start: entry.start,
      end: entry.end,
      private: entry.private,
    }));
    if (!showPrivate) calendar = calendar.filter((entry) => !entry.private);
  }

  const visibleMemory = principal.role === 'owner' ? memoryRules.filter((r) => r.active && !r.deletedAt) : [];

  return {
    orgId,
    role: principal.role,
    principal: { id: principal.id, name: principal.name, email: principal.email },
    generatedAt: nowIso,
    counts,
    items,
    briefs: briefViews,
    tasks: taskViews,
    calendar,
    notifications: principal.role === 'owner' ? notifications : [],
    memoryRules: visibleMemory,
    pendingApprovals: owner ? approvals.filter((a) => a.status === 'pending') : [],
    privateCalendarIncluded: showPrivate,
  };
}

/** Records when a principal opened a work item, so review time can be measured. */
export async function recordInboxOpen(
  store: RecordStore,
  principal: Principal,
  itemId: string,
  nowIso: string,
): Promise<void> {
  await store.put('snapshots', principal.orgId, `inbox_open:${principal.id}:${itemId}`, {
    orgId: principal.orgId,
    principalId: principal.id,
    itemId,
    openedAt: nowIso,
  });
}

async function reviewMsFor(store: RecordStore, principal: Principal, taskId: string, nowIso: string): Promise<number | undefined> {
  const opened = await store.get<{ openedAt: string }>('snapshots', principal.orgId, `inbox_open:${principal.id}:${taskId}`);
  if (!opened) return undefined;
  const diff = Date.parse(nowIso) - Date.parse(opened.openedAt);
  return diff >= 0 ? diff : undefined;
}

export type InboxAction =
  | { type: 'approve_option'; taskId: string; optionId: string; note?: string }
  | { type: 'reject_option'; taskId: string; optionId?: string; note?: string }
  | { type: 'edit_draft'; taskId: string; draftId: string; subject: string; body: string }
  | { type: 'pause_duty'; dutyId: string; note?: string }
  | { type: 'resume_duty'; dutyId: string }
  | { type: 'disconnect_source'; source: 'mail' | 'bank' | 'calendar' | 'documents' | 'all'; note?: string }
  | { type: 'reconnect_source'; source: string }
  | { type: 'add_memory'; text: string; scope: MemoryRule['scope']; expiresAt?: string }
  | { type: 'delete_memory'; ruleId: string }
  | { type: 'approve_pending'; approvalId: string; note?: string }
  | { type: 'reject_pending'; approvalId: string; note?: string };

export interface InboxActionResult {
  ok: boolean;
  reason: string;
  status?: string;
  receiptId?: string;
  actionKey?: string;
  reviewMs?: number;
}

/**
 * Applies an inbox action for the verified principal. Every consequential action goes through
 * approveOptionInRevision / decideApproval -> authorize -> Sandbox with an action key; an
 * inbox button is a UI affordance, not an approval by itself.
 */
export async function performInboxAction(
  store: RecordStore,
  sandbox: ActionExecutor,
  engine: WorkerEngine | null,
  principal: Principal,
  action: InboxAction,
  nowIso: string,
): Promise<InboxActionResult> {
  switch (action.type) {
    case 'approve_option': {
      if (principal.role !== 'owner') return { ok: false, reason: 'Only the owner can approve an option.' };
      const reviewMs = await reviewMsFor(store, principal, action.taskId, nowIso);
      const result: ExecuteResult = await approveOptionInRevision(store, sandbox, principal, {
        taskId: action.taskId,
        optionId: action.optionId,
        nowIso,
        ...(action.note ? { note: action.note } : {}),
        ...(reviewMs !== undefined ? { reviewMs } : {}),
      });
      return {
        ok: result.ok,
        reason: result.reason,
        status: result.approvalStatus,
        ...(result.receipt ? { receiptId: result.receipt.id } : {}),
        ...(result.actionKey ? { actionKey: result.actionKey } : {}),
        ...(reviewMs !== undefined ? { reviewMs } : {}),
      };
    }
    case 'reject_option': {
      if (principal.role !== 'owner') return { ok: false, reason: 'Only the owner can reject an option.' };
      const task = await store.get<Task>('tasks', principal.orgId, action.taskId);
      if (!task) return { ok: false, reason: 'Task not found for this company.' };
      const revision = await store.get<TaskRevision>('task_revisions', principal.orgId, `${task.id}:r${task.revision}`);
      if (!revision) return { ok: false, reason: 'Revision not found.' };
      const option = action.optionId
        ? revision.options.find((o) => o.id === action.optionId)
        : revision.options[0];
      if (!option) return { ok: false, reason: 'Option not found in the current revision.' };
      const draft = option.draftId ? revision.drafts.find((d) => d.id === option.draftId) ?? null : null;
      const built = await parametersForOption({ task, revision, optionId: option.id, draft, nowIso });
      const approval = await requestApproval(store, principal, {
        taskId: task.id,
        optionId: option.id,
        action: built.action,
        parameters: built.parameters,
        nowIso,
      });
      const reviewMs = await reviewMsFor(store, principal, action.taskId, nowIso);
      const result = await decideApproval(store, sandbox, principal, {
        approvalId: approval.id,
        decision: 'reject',
        ...(action.note ? { note: action.note } : {}),
        nowIso,
        ...(reviewMs !== undefined ? { reviewMs } : {}),
      });
      return { ok: result.ok, reason: result.reason, status: result.approvalStatus, ...(reviewMs !== undefined ? { reviewMs } : {}) };
    }
    case 'edit_draft': {
      const result = await editDraftByOwner(store, principal, {
        taskId: action.taskId,
        draftId: action.draftId,
        subject: action.subject,
        body: action.body,
        nowIso,
      });
      return { ok: result.ok, reason: result.reason };
    }
    case 'pause_duty': {
      if (!engine) return { ok: false, reason: 'Worker engine is not available in this process.' };
      const result = await engine.pauseDutyByOwner(principal, action.dutyId, nowIso, action.note);
      return { ok: result.ok, reason: result.reason };
    }
    case 'resume_duty': {
      if (!engine) return { ok: false, reason: 'Worker engine is not available in this process.' };
      const result = await engine.resumeDutyByOwner(principal, action.dutyId, nowIso);
      return { ok: result.ok, reason: result.reason };
    }
    case 'disconnect_source': {
      if (!engine) return { ok: false, reason: 'Worker engine is not available in this process.' };
      const result = await engine.disconnectSourceByOwner(principal, action.source, nowIso, action.note);
      return { ok: result.ok, reason: result.reason };
    }
    case 'reconnect_source': {
      if (!engine) return { ok: false, reason: 'Worker engine is not available in this process.' };
      const result = await engine.reconnectSourceByOwner(principal, action.source, nowIso);
      return { ok: result.ok, reason: result.reason };
    }
    case 'add_memory': {
      const result = await addMemoryRule(store, principal, {
        text: action.text,
        scope: action.scope,
        nowIso,
        ...(action.expiresAt ? { expiresAt: action.expiresAt } : {}),
      });
      return { ok: result.ok, reason: result.reason };
    }
    case 'delete_memory': {
      const result = await deleteMemoryRule(store, principal, action.ruleId, nowIso);
      return { ok: result.ok, reason: result.reason };
    }
    case 'approve_pending':
    case 'reject_pending': {
      const reviewMs = await reviewMsFor(store, principal, action.approvalId, nowIso);
      const result = await decideApproval(store, sandbox, principal, {
        approvalId: action.approvalId,
        decision: action.type === 'approve_pending' ? 'approve' : 'reject',
        ...(action.note ? { note: action.note } : {}),
        nowIso,
        ...(reviewMs !== undefined ? { reviewMs } : {}),
      });
      return {
        ok: result.ok,
        reason: result.reason,
        status: result.approvalStatus,
        ...(result.receipt ? { receiptId: result.receipt.id } : {}),
        ...(result.actionKey ? { actionKey: result.actionKey } : {}),
        ...(reviewMs !== undefined ? { reviewMs } : {}),
      };
    }
    default:
      return { ok: false, reason: 'Unknown inbox action.' };
  }
}

/** Small helper for tests: record an owner decision on the activity trail without side effects. */
export async function noteInboxView(store: RecordStore, principal: Principal, at: string, summary: string): Promise<void> {
  const tx = store.transaction(principal.orgId);
  putActivity(tx, {
    orgId: principal.orgId,
    at,
    actorId: principal.id,
    kind: 'source_read',
    summary,
    details: { role: principal.role },
  });
  await tx.commit();
}
