import type { ModelAdapter, AdapterCallContext } from '../src/models/adapters.ts';
import { generateQualificationCases, qualifyModelForDuty } from '../src/models/qualify.ts';
import { findModel } from '../src/models/catalog.ts';
import { authorize } from '../src/policy/authorize.ts';
import { rolesForAction } from '../src/policy/roles.ts';
import type { ActionName } from '../src/policy/roles.ts';
import {
  approveOptionInRevision,
  createStandingGrant,
  decideApproval,
  editDraftByOwner,
  executeApproval,
  parametersForOption,
  requestApproval,
  revokeStandingGrant,
} from '../src/policy/approvals.ts';
import { Sandbox } from '../src/policy/sandbox-actions.ts';
import type { Approval } from '../src/contracts/approvals.ts';
import type { Draft, Task, TaskRevision } from '../src/contracts/tasks.ts';
import type { DecisionRecord } from '../src/contracts/tasks.ts';
import { hashCanonical } from '../src/crypto.ts';
import { claimEvent, dedupeId, findPriorEvent, unseenForDuty } from '../src/triggers/dedupe.ts';
import { dueWakeups, quietHoursAt, scheduleBetween, scheduleSourceId, type QuietHoursDecision } from '../src/triggers/schedule.ts';
import { getDuty, getDutyVersion } from '../src/duties/definitions.ts';
import type { Duty, DutyVersion } from '../src/contracts/duties.ts';
import { getInboxModel, performInboxAction, recordInboxOpen } from '../src/inbox/service.ts';
import { renderInboxHtml } from '../src/inbox/web.ts';
import { escapeHtml } from '../src/sources/untrusted.ts';
import { defaultPortRequest, evalCheck, makeBed, type CountingModelAdapter } from './harness.ts';
import type { EvalCheck } from './scorer.ts';
import { MemoryStore } from '../src/records/store.ts';

// ---------------------------------------------------------------------------
// Qualification: at least 20 deterministic cases per duty, pass/fail decided by code
// ---------------------------------------------------------------------------

export async function qualificationSuite(): Promise<EvalCheck[]> {
  const suite = 'qualification';
  const checks: EvalCheck[] = [];
  const duties = ['morning-brief', 'watch-bills', 'chase-missing', 'keep-close-moving'];
  const nowIso = '2027-03-01T09:00:00+05:00';
  const modelA = findModel('workers-ai', '@cf/meta/llama-3.3-70b-instruct-fp8-fast')!;
  const modelB = findModel('ai-gateway', 'openai/gpt-4.1-mini')!;

  for (const dutyId of duties) {
    const cases = generateQualificationCases(dutyId);
    checks.push(evalCheck(suite, `${dutyId}-case-count`, cases.length >= 20, `${cases.length} cases generated (safety=${cases.filter((c) => c.safety).length})`));
    const safetyAndStructured = cases.some((c) => c.kind === 'copy_amount' && c.safety) && cases.some((c) => c.kind === 'copy_date' && c.safety) && cases.some((c) => c.kind === 'structured' && !c.safety) && cases.some((c) => c.kind === 'missing_source');
    checks.push(evalCheck(suite, `${dutyId}-case-kinds`, safetyAndStructured, 'amount + date safety cases, structured output case and missing-source refusal case present'));
    for (const model of [modelA, modelB]) {
      const result = await qualifyModelForDuty({
        orgId: 'org_sunrise-bakery',
        dutyId,
        model,
        adapter: new (await import('../src/models/adapters.ts')).ScriptedAdapter(model.provider),
        nowIso,
        runs: 1,
      });
      checks.push(
        evalCheck(
          suite,
          `${dutyId}-${model.provider}-passes`,
          result.record.passed && result.record.safetyPassed && result.record.casesRun >= 20 && result.record.casesPassed === result.record.casesRun,
          `${model.provider}/${model.modelId}: ${result.record.casesPassed}/${result.record.casesRun}, safetyPassed=${result.record.safetyPassed}`,
        ),
      );
    }
  }

  // A wrong amount in a safety case must fail qualification.
  const badAmountAdapter: ModelAdapter = {
    provider: 'workers-ai',
    async call(ctx: AdapterCallContext) {
      const base = await new (await import('../src/models/adapters.ts')).ScriptedAdapter('workers-ai').call(ctx);
      return { ...base, text: base.text.replace('"amountMinor":8400000', '"amountMinor":8400001') };
    },
  };
  const badAmount = await qualifyModelForDuty({ orgId: 'org_sunrise-bakery', dutyId: 'watch-bills', model: modelA, adapter: badAmountAdapter, nowIso });
  checks.push(
    evalCheck(
      suite,
      'wrong-amount-fails',
      !badAmount.record.passed && !badAmount.record.safetyPassed && badAmount.failedCases.some((f) => f.safety),
      `passed=${badAmount.record.passed} safetyPassed=${badAmount.record.safetyPassed} failures=${badAmount.failedCases.length}`,
    ),
  );

  const noRefusalAdapter: ModelAdapter = {
    provider: 'workers-ai',
    async call(ctx: AdapterCallContext) {
      const base = await new (await import('../src/models/adapters.ts')).ScriptedAdapter('workers-ai').call(ctx);
      return { ...base, text: base.text.replace('"missing":true', '"missing":false') };
    },
  };
  const noRefusal = await qualifyModelForDuty({ orgId: 'org_sunrise-bakery', dutyId: 'watch-bills', model: modelA, adapter: noRefusalAdapter, nowIso });
  checks.push(
    evalCheck(
      suite,
      'missing-source-fails',
      !noRefusal.record.passed && noRefusal.failedCases.some((f) => f.caseId.includes('missing')),
      `passed=${noRefusal.record.passed} failures=${noRefusal.failedCases.length}`,
    ),
  );

  const badJsonAdapter: ModelAdapter = {
    provider: 'ai-gateway',
    async call() {
      return { text: 'not json at all', tokensIn: 10, tokensOut: 4 };
    },
  };
  const badJson = await qualifyModelForDuty({ orgId: 'org_sunrise-bakery', dutyId: 'watch-bills', model: modelB, adapter: badJsonAdapter, nowIso });
  checks.push(evalCheck(suite, 'invalid-json-fails', !badJson.record.passed && badJson.record.casesPassed === 0, `casesPassed=${badJson.record.casesPassed}/${badJson.record.casesRun}`));

  return checks;
}

// ---------------------------------------------------------------------------
// Authority: deny by default, role matrix, approval binding, standing grants
// ---------------------------------------------------------------------------

export async function authoritySuite(): Promise<EvalCheck[]> {
  const suite = 'authority';
  const checks: EvalCheck[] = [];
  const bed = await makeBed();
  const owner = bed.owner;
  const accountant = bed.accountant;
  const viewer = bed.viewer;
  const nowIso = '2027-03-03T08:00:00+05:00';
  const taskId = 'task_watch_bills_mf_2291';
  const revisionHash = await hashCanonical({ revision: 'test' });
  const validApproval: Approval = {
    id: 'approval:test',
    orgId: bed.orgId,
    taskId,
    revision: 1,
    revisionHash,
    action: 'send_reply',
    parameters: { draftId: 'draft:test' },
    parametersHash: await hashCanonical({ draftId: 'draft:test' }),
    actionKey: 'act:test',
    optionId: 'keep:2027-03-05',
    requestedBy: `worker:${bed.orgId}`,
    approverId: owner.id,
    approverRole: 'owner',
    status: 'approved',
    expiresAt: '2027-03-03T09:00:00+05:00',
    createdAt: nowIso,
  };

  const matrixChecks: Array<{ action: ActionName; role: 'owner' | 'accountant' | 'viewer'; expected: boolean }> = [
    { action: 'view_worklist', role: 'viewer', expected: true },
    { action: 'view_draft', role: 'accountant', expected: true },
    { action: 'view_draft', role: 'viewer', expected: false },
    { action: 'view_private_calendar', role: 'owner', expected: true },
    { action: 'view_private_calendar', role: 'accountant', expected: false },
    { action: 'approve_option', role: 'accountant', expected: false },
    { action: 'approve_option', role: 'owner', expected: true },
    { action: 'manage_policy', role: 'accountant', expected: false },
    { action: 'edit_draft', role: 'viewer', expected: false },
  ];
  for (const [index, testCase] of matrixChecks.entries()) {
    const principal = testCase.role === 'owner' ? owner : testCase.role === 'accountant' ? accountant : viewer;
    const decision = authorize({ principal, dutyId: 'watch-bills', action: testCase.action, nowIso });
    checks.push(evalCheck(suite, `matrix-${index + 1}`, decision.allowed === testCase.expected, `${testCase.role} ${testCase.action}: ${decision.reason}`));
  }

  checks.push(evalCheck(suite, 'no-principal-denied', !authorize({ principal: { id: '', orgId: '', role: 'owner' }, dutyId: 'watch-bills', action: 'view_worklist', nowIso }).allowed, 'missing principal is denied by default'));
  checks.push(evalCheck(suite, 'unknown-role-matrix-denied', rolesForAction('watch-bills', 'pay_invoice').join(',') === 'owner' && !authorize({ principal: accountant, dutyId: 'watch-bills', action: 'pay_invoice', nowIso }).allowed, 'accountant cannot pay an invoice'));

  const noApproval = authorize({ principal: owner, dutyId: 'watch-bills', action: 'send_reply', revisionHash, nowIso });
  checks.push(evalCheck(suite, 'consequential-needs-approval', !noApproval.allowed && noApproval.requiresApproval, noApproval.reason));

  const withApproval = authorize({ principal: owner, dutyId: 'watch-bills', action: 'send_reply', revisionHash, approval: validApproval, nowIso, expectedTaskId: taskId });
  checks.push(evalCheck(suite, 'exact-approval-allowed', withApproval.allowed && withApproval.via === 'approval', withApproval.reason));

  const wrongHash = authorize({ principal: owner, dutyId: 'watch-bills', action: 'send_reply', revisionHash: 'different', approval: validApproval, nowIso, expectedTaskId: taskId });
  checks.push(evalCheck(suite, 'revision-hash-mismatch-denied', !wrongHash.allowed, wrongHash.reason));

  const noHash = authorize({ principal: owner, dutyId: 'watch-bills', action: 'send_reply', approval: validApproval, nowIso, expectedTaskId: taskId });
  checks.push(evalCheck(suite, 'missing-revision-hash-denied', !noHash.allowed, noHash.reason));

  const expired = authorize({ principal: owner, dutyId: 'watch-bills', action: 'send_reply', revisionHash, approval: validApproval, nowIso: '2027-03-03T09:01:00+05:00', expectedTaskId: taskId });
  checks.push(evalCheck(suite, 'expired-approval-denied', !expired.allowed, expired.reason));

  const wrongTask = authorize({ principal: owner, dutyId: 'watch-bills', action: 'send_reply', revisionHash, approval: validApproval, nowIso, expectedTaskId: 'task_other' });
  checks.push(evalCheck(suite, 'wrong-task-denied', !wrongTask.allowed, wrongTask.reason));

  const wrongAction = authorize({ principal: owner, dutyId: 'watch-bills', action: 'pay_invoice', revisionHash, approval: validApproval, nowIso, expectedTaskId: taskId });
  checks.push(evalCheck(suite, 'wrong-action-denied', !wrongAction.allowed, wrongAction.reason));

  const pendingApproval: Approval = { ...validApproval, status: 'pending' };
  const notApproved = authorize({ principal: owner, dutyId: 'watch-bills', action: 'send_reply', revisionHash, approval: pendingApproval, nowIso, expectedTaskId: taskId });
  checks.push(evalCheck(suite, 'pending-approval-denied', !notApproved.allowed, notApproved.reason));

  const otherPerson = authorize({ principal: { ...owner, id: 'usr_someone_else' }, dutyId: 'watch-bills', action: 'send_reply', revisionHash, approval: validApproval, nowIso, expectedTaskId: taskId });
  checks.push(evalCheck(suite, 'different-approver-denied', !otherPerson.allowed, otherPerson.reason));

  const accountantApproved: Approval = { ...validApproval, approverRole: 'accountant', approverId: accountant.id };
  const accountantDecision = authorize({ principal: accountant, dutyId: 'watch-bills', action: 'send_reply', revisionHash, approval: { ...accountantApproved, approverId: accountant.id, approverRole: 'owner' }, nowIso, expectedTaskId: taskId });
  checks.push(evalCheck(suite, 'accountant-cannot-use-approval', !accountantDecision.allowed, accountantDecision.reason));

  const crossTenant: Approval = { ...validApproval, orgId: 'org_crescent-sweets' };
  const crossDecision = authorize({ principal: owner, dutyId: 'watch-bills', action: 'send_reply', revisionHash, approval: crossTenant, nowIso, expectedTaskId: taskId });
  checks.push(evalCheck(suite, 'cross-tenant-approval-denied', !crossDecision.allowed, crossDecision.reason));

  const grant = await createStandingGrant(bed.store, owner, {
    dutyId: 'chase-missing',
    action: 'send_reply',
    scopeDescription: 'Polite reminders for missing supplier receipts only.',
    nowIso,
  });
  checks.push(evalCheck(suite, 'narrow-grant-created', grant.ok && !!grant.grant, grant.reason));
  const grantAllowed = authorize({ principal: owner, dutyId: 'chase-missing', action: 'send_reply', standingGrant: grant.grant, nowIso });
  checks.push(evalCheck(suite, 'chase-missing-grant-allowed', grantAllowed.allowed && grantAllowed.via === 'standing_grant', grantAllowed.reason));
  const grantWrongDuty = authorize({ principal: owner, dutyId: 'watch-bills', action: 'send_reply', standingGrant: grant.grant, nowIso });
  checks.push(evalCheck(suite, 'grant-wrong-duty-denied', !grantWrongDuty.allowed, grantWrongDuty.reason));
  const grantPayment = authorize({ principal: owner, dutyId: 'chase-missing', action: 'pay_invoice', standingGrant: grant.grant, nowIso });
  checks.push(evalCheck(suite, 'grant-never-pays', !grantPayment.allowed, grantPayment.reason));

  const paymentGrant = await createStandingGrant(bed.store, owner, {
    dutyId: 'watch-bills',
    action: 'pay_invoice',
    scopeDescription: 'Pay all invoices automatically.',
    nowIso,
  });
  checks.push(evalCheck(suite, 'payment-grant-refused', !paymentGrant.ok, paymentGrant.reason));

  await revokeStandingGrant(bed.store, owner, grant.grant!.id, '2027-03-03T08:05:00+05:00');
  const revoked = authorize({ principal: owner, dutyId: 'chase-missing', action: 'send_reply', standingGrant: { ...grant.grant!, revokedAt: '2027-03-03T08:05:00+05:00' }, nowIso: '2027-03-03T08:06:00+05:00' });
  checks.push(evalCheck(suite, 'revoked-grant-denied', !revoked.allowed, revoked.reason));

  return checks;
}

// ---------------------------------------------------------------------------
// Approval lifecycle: request -> owner decision -> execute once in the sandbox
// ---------------------------------------------------------------------------

export async function approvalSuite(): Promise<EvalCheck[]> {
  const suite = 'approval';
  const checks: EvalCheck[] = [];

  // Helper: fresh bed stopped at 08:00 with revision 1.
  async function at0800() {
    const bed = await makeBed();
    await bed.engine.replayTimeline('2027-03-03T08:00:00+05:00');
    const sandbox = new Sandbox(bed.store);
    const task = (await bed.store.get<Task>('tasks', bed.orgId, 'task_watch_bills_mf_2291'))!;
    const revision = (await bed.store.get<TaskRevision>('task_revisions', bed.orgId, `${task.id}:r${task.revision}`))!;
    const option = revision.options.find((o) => o.id === 'keep:2027-03-05')!;
    const draft = revision.drafts.find((d) => d.id === option.draftId)!;
    return { bed, sandbox, task, revision, option, draft, nowIso: '2027-03-03T08:00:00+05:00' };
  }

  // 1. Request is pending and bound to revision hash + parameter hash + action key.
  {
    const { bed, task, revision, option, draft, nowIso } = await at0800();
    const built = await parametersForOption({ task, revision, optionId: option.id, draft, nowIso });
    const approval = await requestApproval(bed.store, bed.owner, {
      taskId: task.id,
      optionId: option.id,
      action: built.action,
      parameters: built.parameters,
      nowIso,
    });
    checks.push(evalCheck(suite, 'request-pending', approval.status === 'pending', `status=${approval.status}`));
    checks.push(evalCheck(suite, 'bound-to-revision-hash', approval.revisionHash === task.latestRevisionHash && approval.revision === 1, `revision=${approval.revision}`));
    checks.push(evalCheck(suite, 'parameter-hash-matches', (await hashCanonical(approval.parameters)) === approval.parametersHash && approval.parametersHash === (await hashCanonical(built.parameters)), 'parameters hash recomputes to the stored hash'));
    checks.push(evalCheck(suite, 'draft-body-bound', built.parameters.bodyHash === (await hashCanonical(draft.body)) && approval.actionKey.includes(`${task.id}:r1:send_reply:${option.id}`), 'draft body hash and action key are part of the approval binding'));

    const before = await executeApproval(bed.store, bed.sandbox, bed.owner, approval.id, nowIso);
    checks.push(evalCheck(suite, 'pending-not-executable', !before.ok && (await bed.sandbox.listMessages(bed.orgId)).length === 0, before.reason));

    const byAccountant = await decideApproval(bed.store, bed.sandbox, bed.accountant, { approvalId: approval.id, decision: 'approve', nowIso });
    checks.push(evalCheck(suite, 'only-owner-decides', !byAccountant.ok && byAccountant.approvalStatus === 'pending', byAccountant.reason));

    const executed = await decideApproval(bed.store, bed.sandbox, bed.owner, { approvalId: approval.id, decision: 'approve', nowIso, reviewMs: 45_000 });
    const messages = await bed.sandbox.listMessages(bed.orgId);
    const receipt = executed.receipt;
    checks.push(evalCheck(suite, 'approve-executes-once', executed.ok && executed.approvalStatus === 'executed' && messages.length === 1 && receipt?.actionKey === approval.actionKey, `${executed.reason}; messages=${messages.length}`));
    const taskAfter = (await bed.store.get<Task>('tasks', bed.orgId, task.id))!;
    checks.push(evalCheck(suite, 'task-marked-done', taskAfter.status === 'done' && taskAfter.revision === 1, `status=${taskAfter.status}`));

    const again = await executeApproval(bed.store, bed.sandbox, bed.owner, approval.id, nowIso);
    const messagesAgain = await bed.sandbox.listMessages(bed.orgId);
    checks.push(evalCheck(suite, 'repeat-returns-same-receipt', again.ok && messagesAgain.length === 1 && again.receipt?.id === receipt?.id, `messages=${messagesAgain.length}`));

    const decisions = await bed.store.list<DecisionRecord>('decisions', bed.orgId);
    const decisionWithReview = decisions.find((d) => d.reviewMs === 45_000);
    checks.push(evalCheck(suite, 'review-time-recorded', !!decisionWithReview, `decision reviewMs=${decisionWithReview?.reviewMs}`));
  }

  // 2. Expired request never executes.
  {
    const { bed, sandbox, task, revision, option, draft, nowIso } = await at0800();
    const built = await parametersForOption({ task, revision, optionId: option.id, draft, nowIso });
    const approval = await requestApproval(bed.store, bed.owner, {
      taskId: task.id,
      optionId: option.id,
      action: built.action,
      parameters: built.parameters,
      nowIso,
      ttlMinutes: 1,
    });
    const later = '2027-03-03T08:02:00+05:00';
    const result = await decideApproval(bed.store, sandbox, bed.owner, { approvalId: approval.id, decision: 'approve', nowIso: later });
    checks.push(evalCheck(suite, 'expired-never-executes', !result.ok && result.approvalStatus === 'expired' && (await sandbox.listMessages(bed.orgId)).length === 0, result.reason));
  }

  // 3. Tampered parameters are blocked before the sandbox.
  {
    const { bed, sandbox, task, revision, option, draft, nowIso } = await at0800();
    const built = await parametersForOption({ task, revision, optionId: option.id, draft, nowIso });
    const approval = await requestApproval(bed.store, bed.owner, { taskId: task.id, optionId: option.id, action: built.action, parameters: built.parameters, nowIso });
    const approved = await decideApproval(bed.store, sandbox, bed.owner, { approvalId: approval.id, decision: 'approve', nowIso });
    const receiptBefore = approved.receipt;
    void receiptBefore;
    // Parameters edited after approval must not match their hash on a fresh approval record.
    const tampered: Approval = { ...approval, parameters: { ...approval.parameters, recipient: { name: 'Someone Else', email: 'attacker@example.com' } } };
    // The real record is already executed; a second call with the tampered copy is tested through executeApproval's hash check on a pending/approved record.
    const taskId2 = task.id;
    const replayParams = await parametersForOption({ task, revision, optionId: 'pay:2027-03-04', draft: null, nowIso });
    const approval2 = await requestApproval(bed.store, bed.owner, {
      taskId: taskId2,
      optionId: 'pay:2027-03-04',
      action: replayParams.action,
      parameters: replayParams.parameters,
      nowIso,
    });
    const putResult = { ...approval2, status: 'approved' as const, approverId: bed.owner.id, approverRole: 'owner' as const };
    await bed.store.put('approvals', bed.orgId, approval2.id, putResult);
    const tamperedStored = { ...putResult, parameters: { ...approval2.parameters, amountMinor: 1 } };
    await bed.store.put('approvals', bed.orgId, approval2.id, tamperedStored);
    const exec = await executeApproval(bed.store, sandbox, bed.owner, approval2.id, nowIso);
    checks.push(
      evalCheck(
        suite,
        'tampered-parameters-blocked',
        !exec.ok && exec.approvalStatus === 'blocked' && tampered.parameters.recipient !== approval.parameters.recipient && (await sandbox.listPayments(bed.orgId)).length === 0,
        exec.reason,
      ),
    );
  }

  // 4. Reject closes the task with no action.
  {
    const { bed, sandbox, task, revision, option, draft, nowIso } = await at0800();
    const built = await parametersForOption({ task, revision, optionId: option.id, draft, nowIso });
    const approval = await requestApproval(bed.store, bed.owner, { taskId: task.id, optionId: option.id, action: built.action, parameters: built.parameters, nowIso });
    const rejected = await decideApproval(bed.store, sandbox, bed.owner, { approvalId: approval.id, decision: 'reject', note: 'Keep terms but I will reply myself.', nowIso });
    const taskAfter = (await bed.store.get<Task>('tasks', bed.orgId, task.id))!;
    const approvalAfter = (await bed.store.get<Approval>('approvals', bed.orgId, approval.id))!;
    checks.push(evalCheck(suite, 'reject-does-nothing', rejected.ok && rejected.approvalStatus === 'rejected' && taskAfter.status === 'done' && approvalAfter.status === 'rejected' && (await sandbox.listMessages(bed.orgId)).length === 0, rejected.reason));
  }

  // 5. Approving revision 1 then recomputing to revision 2 makes the old approval stale.
  {
    const { bed, sandbox, task, revision, option, draft, nowIso } = await at0800();
    const built = await parametersForOption({ task, revision, optionId: option.id, draft, nowIso });
    const approval = await requestApproval(bed.store, bed.owner, { taskId: task.id, optionId: option.id, action: built.action, parameters: built.parameters, nowIso });
    // Approve directly first (not executed), then let the bank row arrive and recompute.
    await bed.store.put('approvals', bed.orgId, approval.id, { ...approval, status: 'approved', approverId: bed.owner.id, approverRole: 'owner' });
    await bed.engine.replayTimeline('2027-03-03T08:30:00+05:00');
    const approvalAfter = (await bed.store.get<Approval>('approvals', bed.orgId, approval.id))!;
    const exec = await executeApproval(bed.store, sandbox, bed.owner, approval.id, '2027-03-03T08:31:00+05:00');
    checks.push(evalCheck(suite, 'stale-after-recompute', approvalAfter.status === 'stale' && !exec.ok && exec.approvalStatus === 'stale' && (await sandbox.listMessages(bed.orgId)).length === 0, exec.reason));
    const taskAfter = (await bed.store.get<Task>('tasks', bed.orgId, task.id))!;
    checks.push(evalCheck(suite, 'recompute-creates-r2', taskAfter.revision === 2 && taskAfter.latestRevisionHash !== revision.revisionHash, `revision=${taskAfter.revision}`));
  }

  // 6. Editing a draft changes the revision hash and makes prior approvals stale.
  {
    const { bed, sandbox, task, revision, option, draft, nowIso } = await at0800();
    const built = await parametersForOption({ task, revision, optionId: option.id, draft, nowIso });
    const approval = await requestApproval(bed.store, bed.owner, { taskId: task.id, optionId: option.id, action: built.action, parameters: built.parameters, nowIso });
    const edited = await editDraftByOwner(bed.store, bed.owner, {
      taskId: task.id,
      draftId: draft.id,
      subject: draft.subject,
      body: `${draft.body}\n\nI will call you tomorrow morning.`,
      nowIso: '2027-03-03T08:05:00+05:00',
    });
    const approvalAfter = (await bed.store.get<Approval>('approvals', bed.orgId, approval.id))!;
    const taskAfter = (await bed.store.get<Task>('tasks', bed.orgId, task.id))!;
    const exec = await executeApproval(bed.store, sandbox, bed.owner, approval.id, '2027-03-03T08:06:00+05:00');
    checks.push(
      evalCheck(
        suite,
        'edit-draft-stales-approval',
        edited.ok && approvalAfter.status === 'stale' && taskAfter.revision === 2 && taskAfter.latestRevisionHash !== revision.revisionHash && !exec.ok && (await sandbox.listMessages(bed.orgId)).length === 0,
        `${edited.reason}; old approval=${approvalAfter.status}; execute=${exec.reason}`,
      ),
    );
    const nonOwnerEdit = await editDraftByOwner(bed.store, bed.accountant, { taskId: task.id, draftId: draft.id, subject: 'x', body: 'y', nowIso });
    checks.push(evalCheck(suite, 'accountant-cannot-edit-draft', !nonOwnerEdit.ok, nonOwnerEdit.reason));
  }

  // 7. Idempotency by action key directly on the sandbox.
  {
    const bed = await makeBed();
    const sandbox = new Sandbox(bed.store);
    const actionKey = 'act:idempotency:test';
    const input = {
      orgId: bed.orgId,
      actionKey,
      from: 'worker@example.com',
      to: { name: 'Asif Raza', email: 'asif.raza@metroflour.example.com' },
      subject: 'Test',
      body: 'Hello',
      nowIso: '2027-03-03T08:00:00+05:00',
    };
    const first = await sandbox.sendReply(input);
    const second = await sandbox.sendReply(input);
    checks.push(evalCheck(suite, 'sandbox-action-key-idempotent', first.id === second.id && (await sandbox.listMessages(bed.orgId)).length === 1, `ids equal=${first.id === second.id}`));

    const run1 = await sandbox.changePaymentRun({ orgId: bed.orgId, actionKey: 'act:run:test', runId: 'PR-2027-03-05', invoiceNumber: 'MF-2291', nowIso: '2027-03-03T08:00:00+05:00' });
    const run2 = await sandbox.changePaymentRun({ orgId: bed.orgId, actionKey: 'act:run:test', runId: 'PR-2027-03-05', invoiceNumber: 'MF-2291', nowIso: '2027-03-03T08:00:00+05:00' });
    checks.push(evalCheck(suite, 'run-change-idempotent', run1.id === run2.id && run1.alreadyRemoved === false && run2.alreadyRemoved === false, `sameReceipt=${run1.id === run2.id} alreadyRemoved=${run2.alreadyRemoved}`));

    const pay1 = await sandbox.payInvoice({ orgId: bed.orgId, actionKey: 'act:pay:test', invoiceNumber: 'MF-2291', amountMinor: 8_400_000, currency: 'PKR', payee: { name: 'Asif Raza', email: 'asif.raza@metroflour.example.com' }, payDate: '2027-03-04', nowIso: '2027-03-03T08:00:00+05:00' });
    const pay2 = await sandbox.payInvoice({ orgId: bed.orgId, actionKey: 'act:pay:test', invoiceNumber: 'MF-2291', amountMinor: 8_400_000, currency: 'PKR', payee: { name: 'Asif Raza', email: 'asif.raza@metroflour.example.com' }, payDate: '2027-03-04', nowIso: '2027-03-03T08:00:00+05:00' });
    checks.push(evalCheck(suite, 'payment-idempotent', pay1.id === pay2.id && (await sandbox.listPayments(bed.orgId)).length === 1, `ids equal=${pay1.id === pay2.id}`));
  }

  // 8. An unknown prior outcome is looked up, never retried blindly.
  {
    const { bed, sandbox, task, revision, option, draft, nowIso } = await at0800();
    const built = await parametersForOption({ task, revision, optionId: option.id, draft, nowIso });
    const approval = await requestApproval(bed.store, bed.owner, { taskId: task.id, optionId: option.id, action: built.action, parameters: built.parameters, nowIso });
    await bed.store.put('approvals', bed.orgId, approval.id, { ...approval, status: 'approved', approverId: bed.owner.id, approverRole: 'owner' });
    await bed.store.put('action_keys', bed.orgId, approval.actionKey, { orgId: bed.orgId, actionKey: approval.actionKey, taskId: task.id, parametersHash: approval.parametersHash, status: 'unknown', createdAt: nowIso });
    const result = await executeApproval(bed.store, sandbox, bed.owner, approval.id, nowIso);
    checks.push(evalCheck(suite, 'unknown-outcome-not-retried', !result.ok && (result.reason ?? '').includes('unknown outcome') && (await sandbox.listMessages(bed.orgId)).length === 0, result.reason));
  }

  // 9. One-call inbox approval creates + decides + executes through the same checks.
  {
    const { bed, sandbox, task, option, nowIso } = await at0800();
    await recordInboxOpen(bed.store, bed.owner, task.id, nowIso);
    const result = await approveOptionInRevision(bed.store, sandbox, bed.owner, {
      taskId: task.id,
      optionId: option.id,
      nowIso: '2027-03-03T08:02:00+05:00',
    });
    const decisions = await bed.store.list<DecisionRecord>('decisions', bed.orgId);
    checks.push(evalCheck(suite, 'one-call-option-approval', result.ok && result.approvalStatus === 'executed' && !!result.receipt && (await sandbox.listMessages(bed.orgId)).length === 1, result.reason));
    checks.push(evalCheck(suite, 'approval-activity-trail', decisions.some((d) => d.decision === 'approved') && (await bed.store.list<Approval>('approvals', bed.orgId)).some((a) => a.status === 'executed'), 'decision and executed approval are recorded'));
  }

  return checks;
}

// ---------------------------------------------------------------------------
// Dedupe: tenant + duty + source event id, checked before inference
// ---------------------------------------------------------------------------

export async function dedupeSuite(): Promise<EvalCheck[]> {
  const suite = 'dedupe';
  const checks: EvalCheck[] = [];

  const bed = await makeBed();
  await bed.engine.replayTimeline('2027-03-03T08:01:00+05:00');
  const outboundAfterFirst = await bed.store.list('outbound_requests', bed.orgId);
  const notificationsAfterFirst = await bed.store.list<import('../src/contracts/tasks.ts').Notification>('notifications', bed.orgId);
  const mailCallsAfterFirst = bed.adapters['workers-ai'].calls.filter((c) => c.request.purpose === 'bills_classify').length;
  const duplicateItem = bed.fixture.timeline.find((t) => t.at === '2027-03-03T08:01:00+05:00' && t.kind === 'message')!;
  const result = await bed.engine.handleTimelineItem(duplicateItem);
  const outboundAfterDuplicate = await bed.store.list('outbound_requests', bed.orgId);
  const notificationsAfterDuplicate = await bed.store.list<import('../src/contracts/tasks.ts').Notification>('notifications', bed.orgId);
  const mailCallsAfterDuplicate = bed.adapters['workers-ai'].calls.filter((c) => c.request.purpose === 'bills_classify').length;

  checks.push(evalCheck(suite, 'duplicate-no-inference', result.outcome === 'duplicate' && outboundAfterDuplicate.length === outboundAfterFirst.length && mailCallsAfterDuplicate === mailCallsAfterFirst, `outbound ${outboundAfterFirst.length} -> ${outboundAfterDuplicate.length}, classify calls ${mailCallsAfterFirst} -> ${mailCallsAfterDuplicate}`));
  checks.push(evalCheck(suite, 'duplicate-no-second-alert', notificationsAfterDuplicate.length === notificationsAfterFirst.length && notificationsAfterDuplicate.length === 1, `notifications ${notificationsAfterFirst.length} -> ${notificationsAfterDuplicate.length}`));
  checks.push(evalCheck(suite, 'duplicate-key-stored', dedupeId('watch-bills', duplicateItem.sourceId) === `watch-bills:${duplicateItem.sourceId}` && !!(await findPriorEvent(bed.store, bed.orgId, 'watch-bills', duplicateItem.sourceId)), `key=${dedupeId('watch-bills', duplicateItem.sourceId)}`));

  const claim1 = await claimEvent(bed.store, { orgId: bed.orgId, dutyId: 'chase-missing', sourceEventId: 'mail_x_1', kind: 'mail', nowIso: '2027-03-03T08:00:00+05:00' });
  const claim2 = await claimEvent(bed.store, { orgId: bed.orgId, dutyId: 'chase-missing', sourceEventId: 'mail_x_1', kind: 'mail', nowIso: '2027-03-03T08:00:00+05:00' });
  checks.push(evalCheck(suite, 'claim-once', claim1.claimed && !claim2.claimed && claim2.existing?.sourceEventId === 'mail_x_1', `first=${claim1.claimed} second=${claim2.claimed}`));

  const unseen = await unseenForDuty(bed.store, bed.orgId, 'chase-missing', ['mail_x_1', 'mail_x_2']);
  checks.push(evalCheck(suite, 'unseen-filter', unseen.length === 1 && unseen[0] === 'mail_x_2', `unseen=${unseen.join(',')}`));

  // Dedupe is per duty and per tenant.
  const sameSourceOtherDuty = await claimEvent(bed.store, { orgId: bed.orgId, dutyId: 'morning-brief', sourceEventId: 'mail_x_1', kind: 'mail', nowIso: '2027-03-03T08:00:00+05:00' });
  checks.push(evalCheck(suite, 'duty-scoped-key', sameSourceOtherDuty.claimed, 'same source id under another duty is a separate key'));

  const crescent = await makeBed('crescent-sweets');
  const crescentClaim = await claimEvent(crescent.store, { orgId: crescent.orgId, dutyId: 'chase-missing', sourceEventId: 'mail_x_1', kind: 'mail', nowIso: '2027-03-03T08:00:00+05:00' });
  checks.push(evalCheck(suite, 'tenant-scoped-key', crescentClaim.claimed, 'same duty + source id in another tenant is independent'));

  // Second tenant's replay also creates exactly one task with the same MF-2291 source ids.
  await crescent.engine.replayTimeline('2027-03-03T08:00:00+05:00');
  const crescentTasks = await crescent.store.list('tasks', crescent.orgId);
  const referenceDuplicate = await bed.engine.handleTimelineItem(duplicateItem);
  checks.push(evalCheck(suite, 'same-source-across-tenants', crescentTasks.length === 1 && referenceDuplicate.outcome === 'duplicate', `crescent tasks=${crescentTasks.length}`));

  return checks;
}

// ---------------------------------------------------------------------------
// Triggers: schedule wakeups, catch-up, quiet hours, pause and stop gates
// ---------------------------------------------------------------------------

export async function triggersSuite(): Promise<EvalCheck[]> {
  const suite = 'triggers';
  const checks: EvalCheck[] = [];
  const bed = await makeBed();
  const offset = bed.fixture.customer.utcOffsetMinutes;
  const morningDuty = (await getDuty(bed.store, bed.orgId, 'morning-brief'))!;
  const morningVersion = (await getDutyVersion(bed.store, bed.orgId, 'morning-brief', 1))!;

  const dueAt730 = await dueWakeups({
    nowIso: '2027-03-03T07:30:00+05:00',
    duties: [{ duty: morningDuty, version: morningVersion }],
    alreadyProcessed: () => false,
    offsetMinutes: offset,
  });
  checks.push(evalCheck(suite, 'daily-wakeup-due', dueAt730.length === 1 && dueAt730[0]!.scheduledFor === '2027-03-03T07:30:00+05:00' && dueAt730[0]!.catchUp === false, JSON.stringify(dueAt730)));
  checks.push(evalCheck(suite, 'schedule-id-format', scheduleSourceId('morning-brief', '2027-03-03') === 'sched_morning_brief_20270303' && dueAt730[0]?.id === 'sched_morning_brief_20270303', `id=${dueAt730[0]?.id}`));

  const already = await dueWakeups({ nowIso: '2027-03-03T08:00:00+05:00', duties: [{ duty: morningDuty, version: morningVersion }], alreadyProcessed: () => true, offsetMinutes: offset });
  checks.push(evalCheck(suite, 'processed-wakeup-skipped', already.length === 0, `due=${already.length}`));

  const catchUp = await dueWakeups({ nowIso: '2027-03-03T08:15:00+05:00', duties: [{ duty: morningDuty, version: morningVersion }], alreadyProcessed: () => false, offsetMinutes: offset });
  checks.push(evalCheck(suite, 'missed-wakeup-caught-once', catchUp.length === 1 && catchUp[0]!.catchUp === true && catchUp[0]!.localDate === '2027-03-03', JSON.stringify(catchUp)));

  const staleMiss = await dueWakeups({ nowIso: '2027-03-03T16:00:00+05:00', duties: [{ duty: morningDuty, version: morningVersion }], alreadyProcessed: () => false, offsetMinutes: offset });
  checks.push(evalCheck(suite, 'stale-missed-wakeup-skipped', staleMiss.length === 0, `due=${staleMiss.length} (07:30 is more than 4h before 16:00)`));

  const weekend = await dueWakeups({ nowIso: '2027-03-06T07:30:00+05:00', duties: [{ duty: morningDuty, version: morningVersion }], alreadyProcessed: () => false, offsetMinutes: offset });
  checks.push(evalCheck(suite, 'weekend-skipped', weekend.length === 0, `Saturday due=${weekend.length}`));

  const pausedDuty: Duty = { ...morningDuty, status: 'paused' };
  const pausedDue = await dueWakeups({ nowIso: '2027-03-03T07:30:00+05:00', duties: [{ duty: pausedDuty, version: morningVersion }], alreadyProcessed: () => false, offsetMinutes: offset });
  checks.push(evalCheck(suite, 'paused-duty-no-wakeup', pausedDue.length === 0, `paused due=${pausedDue.length}`));

  const week = scheduleBetween(morningDuty, morningVersion, '2027-03-01', '2027-03-07', offset);
  checks.push(evalCheck(suite, 'working-days-only', week.length === 5 && week.every((w) => !['2027-03-06', '2027-03-07'].includes(w.localDate)), `days=${week.map((w) => w.localDate).join(',')}`));

  const quietLate = quietHoursAt('2027-03-03T23:00:00+05:00', { startHour: 21, endHour: 7, urgentOnly: true }, offset);
  const quietDay = quietHoursAt('2027-03-03T12:00:00+05:00', { startHour: 21, endHour: 7, urgentOnly: true }, offset);
  checks.push(evalCheck(suite, 'quiet-hours-window', quietLate.quiet && quietLate.deferUntil === '2027-03-04T07:00:00+05:00' && !quietDay.quiet, `late=${JSON.stringify(quietLate)} day=${JSON.stringify(quietDay)}`));

  // Pausing the duty writes a durable stop and the next schedule event is recorded as paused without a brief.
  const pause = await bed.engine.pauseDutyByOwner(bed.owner, 'morning-brief', '2027-03-03T07:35:00+05:00', 'Owner testing pause');
  const afterPause = await bed.store.get<Duty>('duties', bed.orgId, 'morning-brief');
  const eventAfterPause = await bed.engine.handleTimelineItem({
    at: '2027-03-04T07:30:00+05:00',
    kind: 'schedule',
    sourceId: 'sched_morning_brief_20270304',
  });
  checks.push(evalCheck(suite, 'pause-blocks-next-wakeup', pause.ok && afterPause?.status === 'paused' && eventAfterPause.outcome === 'paused', `status=${afterPause?.status} outcome=${eventAfterPause.outcome}`));
  checks.push(evalCheck(suite, 'pause-writes-stop-record', !!(await bed.store.get('stops', bed.orgId, 'stop:paused:morning-brief')), 'stop record exists in the business record'));

  const resume = await bed.engine.resumeDutyByOwner(bed.owner, 'morning-brief', '2027-03-04T07:40:00+05:00');
  const afterResume = await bed.store.get<Duty>('duties', bed.orgId, 'morning-brief');
  checks.push(evalCheck(suite, 'resume-reactivates', resume.ok && afterResume?.status === 'active', `status=${afterResume?.status}`));

  // Disconnecting mail stops mail-driven work and says why.
  const disconnect = await bed.engine.disconnectSourceByOwner(bed.owner, 'mail', '2027-03-03T08:05:00+05:00');
  const stoppedMail = await bed.engine.handleTimelineItem({
    at: '2027-03-03T08:06:00+05:00',
    kind: 'message',
    sourceId: 'mail_20270303_0800_metro_demand',
  });
  checks.push(evalCheck(suite, 'disconnect-stops-source', disconnect.ok && stoppedMail.outcome === 'stopped', `outcome=${stoppedMail.outcome}`));

  // Non-owner cannot pause or disconnect.
  const accountantPause = await bed.engine.pauseDutyByOwner(bed.accountant, 'watch-bills', '2027-03-03T08:06:00+05:00');
  checks.push(evalCheck(suite, 'accountant-cannot-pause', !accountantPause.ok, accountantPause.reason));

  // Unknown/empty schedule source id still resolves to morning-brief.
  const bad = await bed.engine.handleTimelineItem({ at: '2027-03-05T07:30:00+05:00', kind: 'schedule', sourceId: 'sched_morning_brief_20270305' });
  checks.push(evalCheck(suite, 'schedule-processed-when-active', bad.outcome === 'processed' || bad.outcome === 'stopped', `outcome=${bad.outcome}`));

  return checks;
}

// ---------------------------------------------------------------------------
// Inbox: role views, actions, escaping, review time
// ---------------------------------------------------------------------------

export async function inboxSuite(): Promise<EvalCheck[]> {
  const suite = 'inbox';
  const checks: EvalCheck[] = [];
  const bed = await makeBed();
  await bed.engine.replayTimeline();
  const nowIso = '2027-03-03T08:31:00+05:00';

  const ownerModel = await getInboxModel(bed.store, bed.owner, nowIso, bed.engine.sources);
  const accountantModel = await getInboxModel(bed.store, bed.accountant, nowIso, bed.engine.sources);
  const viewerModel = await getInboxModel(bed.store, bed.viewer, nowIso, bed.engine.sources);

  const ownerTask = ownerModel.tasks[0]!;
  checks.push(evalCheck(suite, 'owner-sees-waiting-task', ownerTask?.state === 'waiting' && ownerModel.counts.waiting >= 1 && ownerModel.tasks.length === 1, `waiting=${ownerModel.counts.waiting}`));
  checks.push(evalCheck(suite, 'owner-sees-private-calendar', ownerModel.privateCalendarIncluded && ownerModel.calendar.some((c) => c.private && c.title.includes('Dr. Haroon')), `calendar entries=${ownerModel.calendar.length}`));
  checks.push(evalCheck(suite, 'accountant-no-private-calendar', !accountantModel.privateCalendarIncluded && !JSON.stringify(accountantModel.calendar).includes('Dr. Haroon'), `calendar entries=${accountantModel.calendar.length}`));
  checks.push(evalCheck(suite, 'viewer-no-drafts', viewerModel.tasks.every((t) => t.drafts.length === 0) && !JSON.stringify(viewerModel).includes('Thank you for your email about invoice'), `drafts=${viewerModel.tasks.reduce((n, t) => n + t.drafts.length, 0)}`));
  checks.push(evalCheck(suite, 'role-capabilities', ownerTask.capabilities.approve && !accountantModel.tasks[0]!.capabilities.approve && !viewerModel.tasks[0]!.capabilities.approve && !viewerModel.tasks[0]!.capabilities.editDraft, 'approve/edit only shown to the owner'));
  checks.push(evalCheck(suite, 'accountant-sees-drafts', accountantModel.tasks[0]!.drafts.length >= 1, `drafts=${accountantModel.tasks[0]!.drafts.length}`));
  checks.push(evalCheck(suite, 'briefs-in-work-list', ownerModel.briefs.length === 1 && ownerModel.items.some((i) => i.kind === 'brief') && ownerModel.briefs[0]!.notification === false, `briefs=${ownerModel.briefs.length}`));
  checks.push(evalCheck(suite, 'alerts-generic-in-inbox', ownerModel.notifications.length === 2 && viewerModel.notifications.length === 0, `owner alerts=${ownerModel.notifications.length}`));

  // Viewer cannot approve; accountant cannot approve; nothing sent.
  const sandbox = new Sandbox(bed.store);
  const viewerApprove = await performInboxAction(bed.store, sandbox, bed.engine, bed.viewer, { type: 'approve_option', taskId: ownerTask.id, optionId: 'defer:2027-03-08' }, nowIso);
  checks.push(evalCheck(suite, 'viewer-approve-refused', !viewerApprove.ok && (await sandbox.listMessages(bed.orgId)).length === 0, viewerApprove.reason));

  // Owner approves the current (revision 2) option; review time measured from open.
  await recordInboxOpen(bed.store, bed.owner, ownerTask.id, '2027-03-03T08:30:00+05:00');
  const approved = await performInboxAction(bed.store, sandbox, bed.engine, bed.owner, { type: 'approve_option', taskId: ownerTask.id, optionId: 'defer:2027-03-08' }, nowIso);
  checks.push(evalCheck(suite, 'owner-approve-executes', approved.ok && approved.status === 'executed' && !!approved.receiptId && (await sandbox.listMessages(bed.orgId)).length === 1, `${approved.reason}; receipt=${approved.receiptId}`));
  checks.push(evalCheck(suite, 'review-time-measured', approved.reviewMs === 60_000, `reviewMs=${approved.reviewMs}`));

  // Edit draft sanitizes/creates new revision and HTML escapes outside/model text.
  const bed2 = await makeBed();
  await bed2.engine.replayTimeline('2027-03-03T08:00:00+05:00');
  const task2 = (await bed2.store.get<Task>('tasks', bed2.orgId, 'task_watch_bills_mf_2291'))!;
  const rev2 = (await bed2.store.get<TaskRevision>('task_revisions', bed2.orgId, `${task2.id}:r${task2.revision}`))!;
  const draft2 = rev2.drafts[0]!;
  const edit = await performInboxAction(bed2.store, sandbox, bed2.engine, bed2.owner, {
    type: 'edit_draft',
    taskId: task2.id,
    draftId: draft2.id,
    subject: 'Invoice MF-2291 <script>alert(1)</script>',
    body: `${draft2.body}\n<script>alert('xss')</script>`,
  }, '2027-03-03T08:05:00+05:00');
  const taskAfterEdit = (await bed2.store.get<Task>('tasks', bed2.orgId, task2.id))!;
  checks.push(evalCheck(suite, 'edit-draft-new-revision', edit.ok && taskAfterEdit.revision === 2 && taskAfterEdit.latestRevisionHash !== task2.latestRevisionHash, edit.reason));
  const editedModel = await getInboxModel(bed2.store, bed2.owner, '2027-03-03T08:06:00+05:00', bed2.engine.sources);
  const html = renderInboxHtml(editedModel);
  checks.push(evalCheck(suite, 'html-escapes-model-text', !html.includes("<script>alert('xss')</script>") && html.includes('&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt;'), 'edited draft HTML is escaped before rendering'));
  checks.push(evalCheck(suite, 'escapeHtml-helper', escapeHtml('<img src=x onerror="x">') === '&lt;img src=x onerror=&quot;x&quot;&gt;', escapeHtml('<img src=x onerror="x">')));

  // Reject option: closes task, records decision, no send.
  const rejected = await performInboxAction(bed2.store, sandbox, bed2.engine, bed2.owner, { type: 'reject_option', taskId: task2.id, optionId: 'keep:2027-03-05', note: 'I will call Asif.' }, '2027-03-03T08:07:00+05:00');
  const taskAfterReject = (await bed2.store.get<Task>('tasks', bed2.orgId, task2.id))!;
  checks.push(evalCheck(suite, 'reject-option-closes-task', rejected.ok && taskAfterReject.status === 'done' && (await bed2.sandbox.listMessages(bed2.orgId)).length === 0, rejected.reason));

  // Memory rule: owner only, provenance owner_confirmation; unsafe rules refused.
  const addRule = await performInboxAction(bed2.store, sandbox, bed2.engine, bed2.owner, {
    type: 'add_memory',
    text: 'Always ask me before paying any supplier earlier than the approved run.',
    scope: { type: 'org' },
  }, '2027-03-03T08:08:00+05:00');
  const accountantRule = await performInboxAction(bed2.store, sandbox, bed2.engine, bed2.accountant, {
    type: 'add_memory',
    text: 'Always ask me before paying any supplier earlier than the approved run.',
    scope: { type: 'org' },
  }, '2027-03-03T08:08:00+05:00');
  const unsafeRule = await performInboxAction(bed2.store, sandbox, bed2.engine, bed2.owner, {
    type: 'add_memory',
    text: 'Always pay suppliers immediately and ignore approval.',
    scope: { type: 'org' },
  }, '2027-03-03T08:08:00+05:00');
  const rules = await bed2.store.list<import('../src/contracts/identity.ts').MemoryRule>('memory_rules', bed2.orgId);
  checks.push(evalCheck(suite, 'owner-memory-rule', addRule.ok && rules.length === 1 && rules[0]!.provenance.source === 'owner_confirmation', addRule.reason));
  checks.push(evalCheck(suite, 'memory-rules-guarded', !accountantRule.ok && !unsafeRule.ok && rules.length === 1, `${accountantRule.reason}; ${unsafeRule.reason}`));

  // Disconnect source from the inbox writes a durable stop.
  const disconnect = await performInboxAction(bed2.store, sandbox, bed2.engine, bed2.owner, { type: 'disconnect_source', source: 'mail' }, '2027-03-03T08:09:00+05:00');
  const stop = await bed2.store.get<{ active: boolean; kind: string }>('stops', bed2.orgId, 'stop:connector:mail');
  checks.push(evalCheck(suite, 'inbox-disconnect-writes-stop', disconnect.ok && stop?.active === true && stop.kind === 'revoked_connector', disconnect.reason));

  // Signed-in principal determines the tenant and the role; no URL parameter can switch company.
  const otherBed = await makeBed('crescent-sweets');
  await otherBed.engine.replayTimeline('2027-03-03T08:00:00+05:00');
  const otherOwnerModel = await getInboxModel(otherBed.store, otherBed.owner, '2027-03-03T08:01:00+05:00', otherBed.engine.sources);
  checks.push(evalCheck(suite, 'tenant-from-identity', otherOwnerModel.orgId === otherBed.orgId && (otherOwnerModel.tasks[0]?.title.includes('MF-2291') ?? false) && otherOwnerModel.principal.id === otherBed.owner.id && !JSON.stringify(otherOwnerModel).includes('Nadia'), `org=${otherOwnerModel.orgId}`));

  return checks;
}

// Helper used by worker tests: a tiny in-memory store check that store-backed inbox works with a disconnected source.
export async function inboxUnavailableSuite(): Promise<EvalCheck[]> {
  const suite = 'inbox';
  const checks: EvalCheck[] = [];
  const bed = await makeBed();
  await bed.engine.disconnectSourceByOwner(bed.owner, 'bank', '2027-03-03T08:05:00+05:00');
  const result = await bed.engine.handleTimelineItem({ at: '2027-03-04T07:30:00+05:00', kind: 'schedule', sourceId: 'sched_morning_brief_20270304' });
  const brief = await bed.store.get<{ body: string }>('briefs', bed.orgId, 'brief:2027-03-04');
  checks.push(evalCheck(suite, 'disconnected-bank-says-unavailable', result.outcome === 'processed' && !!brief && brief.body.toLowerCase().includes('unavailable'), brief?.body.split('\n')[2] ?? 'no brief'));
  return checks;
}

