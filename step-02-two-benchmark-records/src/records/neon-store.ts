import { neon } from '@neondatabase/serverless';
import type { AuthSession, LoginAttempt, Principal } from '../contracts/identity.ts';
import { TENANT_TABLES, type RecordStore, type TenantTable, type WriteTx } from './store.ts';

type NeonSql = ReturnType<typeof neon>;

function assertTable(table: TenantTable): TenantTable {
  if (!TENANT_TABLES.includes(table)) throw new Error(`Unknown tenant table: ${String(table)}`);
  return table;
}

function ident(table: TenantTable): string {
  // Table names come only from the TENANT_TABLES whitelist, never from input.
  assertTable(table);
  return `"${table}"`;
}

interface PendingWrite {
  op: 'put' | 'remove';
  table: TenantTable;
  id: string;
  value?: unknown;
}

class NeonWriteTx implements WriteTx {
  private readonly overlay = new Map<TenantTable, Map<string, unknown>>();
  private readonly writes: PendingWrite[] = [];

  private readonly store: NeonRecordStore;
  private readonly sql: NeonSql;
  readonly orgId: string;

  constructor(store: NeonRecordStore, sql: NeonSql, orgId: string) {
    this.store = store;
    this.sql = sql;
    this.orgId = orgId;
  }

  get dirty(): boolean {
    return this.writes.length > 0;
  }

  async get<T>(table: TenantTable, id: string): Promise<T | null> {
    const pending = this.overlay.get(table)?.get(id);
    if (pending === TOMBSTONE) return null;
    if (pending !== undefined) return structuredClone(pending as T);
    return this.store.get<T>(table, this.orgId, id);
  }

  async list<T>(table: TenantTable): Promise<T[]> {
    const ordered = new Map<string, T>();
    for (const row of await this.store.listRaw<T>(table, this.orgId)) ordered.set(row.id, row.data);
    for (const [id, value] of this.overlay.get(table) ?? []) {
      if (value === TOMBSTONE) ordered.delete(id);
      else ordered.set(id, value as T);
    }
    return [...ordered.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, data]) => structuredClone(data));
  }

  put<T>(table: TenantTable, id: string, value: T): void {
    assertTable(table);
    if (!this.overlay.has(table)) this.overlay.set(table, new Map());
    this.overlay.get(table)!.set(id, structuredClone(value));
    this.writes.push({ op: 'put', table, id, value: structuredClone(value) });
  }

  remove(table: TenantTable, id: string): void {
    assertTable(table);
    if (!this.overlay.has(table)) this.overlay.set(table, new Map());
    this.overlay.get(table)!.set(id, TOMBSTONE);
    this.writes.push({ op: 'remove', table, id });
  }

  async commit(): Promise<void> {
    if (this.writes.length === 0) return;
    const queries = [
      this.sql.query("SELECT set_config('app.current_org_id', $1, true)", [this.orgId]),
      ...this.writes.map((write) => {
        if (write.op === 'remove') {
          return this.sql.query(`DELETE FROM ${ident(write.table)} WHERE org_id = $1 AND id = $2`, [this.orgId, write.id]);
        }
        return this.sql.query(
          `INSERT INTO ${ident(write.table)} (org_id, id, data) VALUES ($1, $2, $3::jsonb)
           ON CONFLICT (org_id, id) DO UPDATE SET data = EXCLUDED.data`,
          [this.orgId, write.id, JSON.stringify(write.value)],
        );
      }),
    ];
    // One HTTP round trip, one Postgres transaction: all writes land together or not at all.
    await (this.sql.transaction as (q: unknown[]) => Promise<unknown>)(queries);
    this.writes.length = 0;
    this.overlay.clear();
  }
}

const TOMBSTONE = Symbol('deleted');

/**
 * Neon Postgres implementation. Tenant data is read and written only inside statements
 * where `app.current_org_id` is set transaction-locally, so row-level security applies to
 * every query. The connection used in production should be a non-owner role (`app_user`),
 * which is what the migration creates.
 */
export class NeonRecordStore implements RecordStore {
  private readonly sql: NeonSql;

  constructor(databaseUrl: string) {
    this.sql = neon(databaseUrl);
  }

  private async scopedRead<T>(table: TenantTable, orgId: string, sqlText: string, params: unknown[]): Promise<T[]> {
    const result = await (this.sql.transaction as (q: unknown[]) => Promise<Array<unknown>>)([
      this.sql.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]),
      this.sql.query(sqlText, params),
    ]);
    return (result[1] as T[]) ?? [];
  }

  async get<T>(table: TenantTable, orgId: string, id: string): Promise<T | null> {
    const rows = await this.scopedRead<{ data: T }>(
      table,
      orgId,
      `SELECT data FROM ${ident(table)} WHERE org_id = $1 AND id = $2`,
      [orgId, id],
    );
    return rows[0] ? structuredClone(rows[0].data) : null;
  }

  async listRaw<T>(table: TenantTable, orgId: string): Promise<Array<{ id: string; data: T }>> {
    const rows = await this.scopedRead<{ id: string; data: T }>(
      table,
      orgId,
      `SELECT id, data FROM ${ident(table)} WHERE org_id = $1 ORDER BY id`,
      [orgId],
    );
    return rows.map((r) => ({ id: r.id, data: structuredClone(r.data) }));
  }

  async list<T>(table: TenantTable, orgId: string): Promise<T[]> {
    return (await this.listRaw<T>(table, orgId)).map((r) => r.data);
  }

  async put<T>(table: TenantTable, orgId: string, id: string, value: T): Promise<void> {
    const tx = this.transaction(orgId);
    tx.put(table, id, value);
    await tx.commit();
  }

  async remove(table: TenantTable, orgId: string, id: string): Promise<void> {
    const tx = this.transaction(orgId);
    tx.remove(table, id);
    await tx.commit();
  }

  transaction(orgId: string): WriteTx {
    return new NeonWriteTx(this, this.sql, orgId);
  }

  async getPrincipalByTokenHash(tokenHash: string): Promise<Principal | null> {
    const rows = (await this.sql.query('SELECT data FROM principals WHERE token_hash = $1', [tokenHash])) as Array<{
      data: Principal;
    }>;
    return rows[0] ? structuredClone(rows[0].data) : null;
  }

  async getPrincipal(orgId: string, id: string): Promise<Principal | null> {
    const rows = (await this.sql.query('SELECT data FROM principals WHERE org_id = $1 AND id = $2', [
      orgId,
      `${orgId}:${id}`,
    ])) as Array<{ data: Principal }>;
    return rows[0] ? structuredClone(rows[0].data) : null;
  }

  async putPrincipal(principal: Principal): Promise<void> {
    await this.sql.query(
      `INSERT INTO principals (id, org_id, token_hash, data) VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (id) DO UPDATE SET org_id = EXCLUDED.org_id, token_hash = EXCLUDED.token_hash, data = EXCLUDED.data`,
      [`${principal.orgId}:${principal.id}`, principal.orgId, principal.tokenHash, JSON.stringify(principal)],
    );
  }

  async listPrincipals(orgId: string): Promise<Principal[]> {
    const rows = (await this.sql.query('SELECT data FROM principals WHERE org_id = $1 ORDER BY id', [orgId])) as Array<{
      data: Principal;
    }>;
    return rows.map((r) => structuredClone(r.data));
  }

  async putSession(session: AuthSession): Promise<void> {
    await this.sql.query(
      `INSERT INTO sessions (id, token_hash, org_id, data, expires_at, revoked_at)
       VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz, $6::timestamptz)
       ON CONFLICT (id) DO UPDATE SET
         token_hash = EXCLUDED.token_hash,
         org_id = EXCLUDED.org_id,
         data = EXCLUDED.data,
         expires_at = EXCLUDED.expires_at,
         revoked_at = EXCLUDED.revoked_at`,
      [
        session.id,
        session.tokenHash,
        session.orgId,
        JSON.stringify(session),
        session.expiresAt,
        session.revokedAt ?? null,
      ],
    );
  }

  async getSessionByTokenHash(tokenHash: string): Promise<AuthSession | null> {
    const rows = (await this.sql.query('SELECT data FROM sessions WHERE token_hash = $1', [tokenHash])) as Array<{
      data: AuthSession;
    }>;
    return rows[0] ? structuredClone(rows[0].data) : null;
  }

  async revokeSession(tokenHash: string, revokedAt: string): Promise<void> {
    await this.sql.query(
      `UPDATE sessions
       SET revoked_at = $2::timestamptz,
           data = data || jsonb_build_object('revokedAt', $2::text)
       WHERE token_hash = $1 AND revoked_at IS NULL`,
      [tokenHash, revokedAt],
    );
  }

  async revokeSessionsForOrg(orgId: string, revokedAt: string): Promise<number> {
    const rows = (await this.sql.query(
      `UPDATE sessions
       SET revoked_at = $2::timestamptz,
           data = data || jsonb_build_object('revokedAt', $2::text)
       WHERE org_id = $1 AND revoked_at IS NULL
       RETURNING id`,
      [orgId, revokedAt],
    )) as Array<{ id: string }>;
    return rows.length;
  }

  async deleteExpiredSessions(nowIso: string): Promise<number> {
    const rows = (await this.sql.query(
      'DELETE FROM sessions WHERE expires_at <= $1::timestamptz RETURNING id',
      [nowIso],
    )) as Array<{ id: string }>;
    return rows.length;
  }

  async getLoginAttempt(keyHash: string): Promise<LoginAttempt | null> {
    const rows = (await this.sql.query('SELECT data FROM login_attempts WHERE key_hash = $1', [keyHash])) as Array<{
      data: LoginAttempt;
    }>;
    return rows[0] ? structuredClone(rows[0].data) : null;
  }

  async putLoginAttempt(attempt: LoginAttempt): Promise<void> {
    await this.sql.query(
      `INSERT INTO login_attempts (key_hash, attempts, window_start, locked_until, updated_at, data)
       VALUES ($1, $2, $3::timestamptz, $4::timestamptz, $5::timestamptz, $6::jsonb)
       ON CONFLICT (key_hash) DO UPDATE SET
         attempts = EXCLUDED.attempts,
         window_start = EXCLUDED.window_start,
         locked_until = EXCLUDED.locked_until,
         updated_at = EXCLUDED.updated_at,
         data = EXCLUDED.data`,
      [
        attempt.keyHash,
        attempt.attempts,
        attempt.windowStart,
        attempt.lockedUntil ?? null,
        attempt.updatedAt,
        JSON.stringify(attempt),
      ],
    );
  }

  async deleteLoginAttempt(keyHash: string): Promise<void> {
    await this.sql.query('DELETE FROM login_attempts WHERE key_hash = $1', [keyHash]);
  }

  async deleteExpiredLoginAttempts(nowIso: string): Promise<number> {
    const rows = (await this.sql.query(
      `DELETE FROM login_attempts
       WHERE updated_at <= $1::timestamptz - interval '24 hours'
         AND (locked_until IS NULL OR locked_until <= $1::timestamptz)
       RETURNING key_hash`,
      [nowIso],
    )) as Array<{ key_hash: string }>;
    return rows.length;
  }

  async exportTenant(orgId: string): Promise<Record<string, Array<{ id: string; data: unknown }>>> {
    const out: Record<string, Array<{ id: string; data: unknown }>> = {};
    for (const table of TENANT_TABLES) {
      const rows = await this.listRaw(table, orgId);
      if (rows.length) out[table] = rows;
    }
    return out;
  }

  async listOrgIds(): Promise<string[]> {
    // Query principals (non-RLS lookup table granted SELECT to app_user) so listing
    // provisioned orgs works reliably even under FORCE ROW LEVEL SECURITY.
    const rows = (await this.sql.query('SELECT DISTINCT org_id FROM principals ORDER BY org_id')) as Array<{
      org_id: string;
    }>;
    return rows.map((row) => row.org_id);
  }
}

export function createNeonStore(databaseUrl: string): NeonRecordStore {
  return new NeonRecordStore(databaseUrl);
}
