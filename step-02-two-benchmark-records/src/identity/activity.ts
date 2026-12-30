import type { ActivityRecord } from '../contracts/identity.ts';
import type { RecordStore, WriteTx } from '../records/store.ts';
import { randomId } from '../crypto.ts';

export type ActivityInput = Omit<ActivityRecord, 'id'> & { id?: string };

/** Builds an activity record; the caller writes it in the same transaction as the effect it describes. */
export function makeActivity(input: ActivityInput): ActivityRecord {
  return { ...input, id: input.id ?? randomId('act'), details: input.details ?? {} };
}

export async function appendActivity(store: RecordStore, orgId: string, input: ActivityInput): Promise<ActivityRecord> {
  const record = makeActivity(input);
  await store.put('activity', orgId, record.id, record);
  return record;
}

export function putActivity(tx: WriteTx, input: ActivityInput): ActivityRecord {
  const record = makeActivity(input);
  tx.put('activity', record.id, record);
  return record;
}

/** "What did you do today?" is answered from the activity records, never from a model's memory. */
export async function activityForLocalDate(
  store: RecordStore,
  orgId: string,
  localDate: string,
  offsetMinutes: number,
): Promise<ActivityRecord[]> {
  const rows = await store.list<ActivityRecord>('activity', orgId);
  return rows
    .filter((r) => {
      const shifted = new Date(Date.parse(r.at) + offsetMinutes * 60_000).toISOString().slice(0, 10);
      return shifted === localDate;
    })
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
}
