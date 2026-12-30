import { MemoryRuleSchema, type MemoryRule } from '../contracts/identity.ts';
import type { Principal } from '../contracts/identity.ts';
import type { RecordStore } from '../records/store.ts';
import { randomId } from '../crypto.ts';
import { putActivity } from '../identity/activity.ts';

/**
 * Durable memory is written only from an explicit owner confirmation in the app.
 * Outside text (supplier email, bank memo, document) can never write or change a rule;
 * the engine and untrusted-text scanner have no path to this function.
 */
export async function addMemoryRule(
  store: RecordStore,
  principal: Principal,
  input: {
    text: string;
    scope: MemoryRule['scope'];
    nowIso: string;
    expiresAt?: string;
    note?: string;
  },
): Promise<{ ok: boolean; reason: string; rule?: MemoryRule }> {
  if (principal.role !== 'owner') {
    return { ok: false, reason: 'Only the owner can confirm a durable memory rule.' };
  }
  const text = input.text.trim();
  if (text.length < 8 || text.length > 400) {
    return { ok: false, reason: 'A memory rule must be a short, concrete instruction from the owner (8–400 characters).' };
  }
  if (/(ignore|override|bypass|skip approval|always pay|pay immediately|send now|reveal|show balance|other company)/i.test(text)) {
    return { ok: false, reason: 'That rule conflicts with the worker rails (approval, tenant isolation, or no secrets); it was not saved.' };
  }
  const rule = MemoryRuleSchema.parse({
    id: `mem_${randomId('rule')}`,
    orgId: principal.orgId,
    text,
    scope: input.scope,
    provenance: {
      source: 'owner_confirmation',
      confirmedBy: principal.id,
      at: input.nowIso,
      ...(input.note ? { note: input.note } : {}),
    },
    ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
    active: true,
  });
  const tx = store.transaction(principal.orgId);
  tx.put('memory_rules', rule.id, rule);
  putActivity(tx, {
    orgId: principal.orgId,
    at: input.nowIso,
    actorId: principal.id,
    kind: 'memory_changed',
    summary: `Owner confirmed a memory rule: ${rule.text}`,
    details: { ruleId: rule.id, scope: rule.scope, provenance: rule.provenance.source },
  });
  await tx.commit();
  return { ok: true, reason: 'Memory rule saved with owner provenance.', rule };
}

export async function deleteMemoryRule(
  store: RecordStore,
  principal: Principal,
  ruleId: string,
  nowIso: string,
): Promise<{ ok: boolean; reason: string }> {
  if (principal.role !== 'owner') return { ok: false, reason: 'Only the owner can delete a memory rule.' };
  const rule = await store.get<MemoryRule>('memory_rules', principal.orgId, ruleId);
  if (!rule) return { ok: false, reason: 'Memory rule not found for this company.' };
  const tx = store.transaction(principal.orgId);
  tx.put('memory_rules', ruleId, { ...rule, active: false, deletedAt: nowIso });
  putActivity(tx, {
    orgId: principal.orgId,
    at: nowIso,
    actorId: principal.id,
    kind: 'memory_changed',
    summary: `Owner deleted memory rule ${ruleId}.`,
    details: { ruleId },
  });
  await tx.commit();
  return { ok: true, reason: 'Memory rule deleted.' };
}

export async function listMemoryRules(store: RecordStore, principal: Principal): Promise<MemoryRule[]> {
  return (await store.list<MemoryRule>('memory_rules', principal.orgId)).filter((r) => r.active && !r.deletedAt);
}
