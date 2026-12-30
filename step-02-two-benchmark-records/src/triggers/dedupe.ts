import type { EventKeyRecord, SourceEventKind } from '../contracts/events.ts';
import type { RecordStore } from '../records/store.ts';

/**
 * Tenant + duty + source event id is the dedupe key. It is checked before any model call,
 * so a duplicate delivery (same email, same bank row, same schedule) costs zero inference
 * and never creates a second task or alert.
 */
export function dedupeId(dutyId: string, sourceEventId: string): string {
  return `${dutyId}:${sourceEventId}`;
}

export async function findPriorEvent(
  store: RecordStore,
  orgId: string,
  dutyId: string,
  sourceEventId: string,
): Promise<EventKeyRecord | null> {
  return store.get<EventKeyRecord>('event_keys', orgId, dedupeId(dutyId, sourceEventId));
}

export interface ClaimResult {
  claimed: boolean;
  existing?: EventKeyRecord;
}

/**
 * Checks and records the dedupe key in one tenant transaction. Callers that do heavy work
 * after the claim should instead rely on WorkerEngine's atomic event-key write at the end
 * of the work; this helper is for the trigger/dispatch layer.
 */
export async function claimEvent(
  store: RecordStore,
  input: {
    orgId: string;
    dutyId: string;
    sourceEventId: string;
    kind: SourceEventKind;
    nowIso: string;
    outcome?: EventKeyRecord['outcome'];
  },
): Promise<ClaimResult> {
  const existing = await findPriorEvent(store, input.orgId, input.dutyId, input.sourceEventId);
  if (existing) return { claimed: false, existing };
  const tx = store.transaction(input.orgId);
  const record: EventKeyRecord = {
    orgId: input.orgId,
    dutyId: input.dutyId as EventKeyRecord['dutyId'],
    sourceEventId: input.sourceEventId,
    receivedAt: input.nowIso,
    kind: input.kind,
    outcome: input.outcome ?? 'processed',
  };
  tx.put('event_keys', dedupeId(input.dutyId, input.sourceEventId), record);
  await tx.commit();
  return { claimed: true };
}

/** Group inbound ids for a duty and keep only those never seen for this tenant. */
export async function unseenForDuty(
  store: RecordStore,
  orgId: string,
  dutyId: string,
  sourceEventIds: string[],
): Promise<string[]> {
  const seen = new Set<string>();
  for (const id of sourceEventIds) {
    if (await findPriorEvent(store, orgId, dutyId, id)) seen.add(id);
  }
  return sourceEventIds.filter((id) => !seen.has(id));
}
