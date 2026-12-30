import type { AuthSession, LoginAttempt, Principal } from '../contracts/identity.ts';

/**
 * Tenant-scoped tables in the business record. Every table has (org_id, id, data jsonb)
 * and Postgres row-level security keyed on `app.current_org_id`.
 */
export const TENANT_TABLES = [
  'tenant_configs',
  'duties',
  'duty_versions',
  'duty_audit',
  'event_keys',
  'wakeups',
  'tasks',
  'task_revisions',
  'drafts',
  'notifications',
  'briefs',
  'decisions',
  'approvals',
  'standing_grants',
  'receipts',
  'action_keys',
  'outbound_requests',
  'qualifications',
  'provider_policies',
  'routes',
  'worker_identities',
  'spend_entries',
  'activity',
  'stops',
  'memory_rules',
  'sandbox_messages',
  'sandbox_payment_runs',
  'sandbox_payments',
  'snapshots',
  'signals',
  'source_mail',
  'source_bank_rows',
  'source_calendar',
  'source_documents',
  'delivery_attempts',
] as const;
export type TenantTable = (typeof TENANT_TABLES)[number];

/**
 * A per-tenant unit of work. Writes are buffered and committed in one transaction,
 * so the event key, task, revision, draft and notification land together or not at all.
 * Reads see the buffered writes first.
 */
export interface WriteTx {
  get<T>(table: TenantTable, id: string): Promise<T | null>;
  list<T>(table: TenantTable): Promise<T[]>;
  put<T>(table: TenantTable, id: string, value: T): void;
  remove(table: TenantTable, id: string): void;
  /** True when this unit of work changed anything. */
  readonly dirty: boolean;
  commit(): Promise<void>;
}

export interface RecordStore {
  /** Read one document. Returns a defensive copy. */
  get<T>(table: TenantTable, orgId: string, id: string): Promise<T | null>;
  /** List every document for one tenant in one table (ordered by id). */
  list<T>(table: TenantTable, orgId: string): Promise<T[]>;
  /** Upsert one document outside an explicit unit of work. */
  put<T>(table: TenantTable, orgId: string, id: string, value: T): Promise<void>;
  remove(table: TenantTable, orgId: string, id: string): Promise<void>;
  /** Begin a unit of work for one tenant. The tenant is fixed for the whole unit. */
  transaction(orgId: string): WriteTx;
  /** Identity lookup used before a tenant is known (auth). */
  getPrincipalByTokenHash(tokenHash: string): Promise<Principal | null>;
  getPrincipal(orgId: string, id: string): Promise<Principal | null>;
  putPrincipal(principal: Principal): Promise<void>;
  listPrincipals(orgId: string): Promise<Principal[]>;
  /** Browser sessions: opaque token hashes with expiry and revocation. */
  putSession(session: AuthSession): Promise<void>;
  getSessionByTokenHash(tokenHash: string): Promise<AuthSession | null>;
  revokeSession(tokenHash: string, revokedAt: string): Promise<void>;
  revokeSessionsForOrg(orgId: string, revokedAt: string): Promise<number>;
  deleteExpiredSessions(nowIso: string): Promise<number>;
  /** Failed sign-in counters keyed by hashed client IP / IP+email pair. */
  getLoginAttempt(keyHash: string): Promise<LoginAttempt | null>;
  putLoginAttempt(attempt: LoginAttempt): Promise<void>;
  deleteLoginAttempt(keyHash: string): Promise<void>;
  deleteExpiredLoginAttempts(nowIso: string): Promise<number>;
  /** All documents for one tenant, for exports and leak scans. */
  exportTenant(orgId: string): Promise<Record<string, Array<{ id: string; data: unknown }>>>;
  /** Every org id that has any row in the record. */
  listOrgIds(): Promise<string[]>;
}

const clone = <T>(value: T): T => structuredClone(value);
const TOMBSTONE = Symbol('deleted');

export class MemoryWriteTx implements WriteTx {
  private readonly overlay = new Map<TenantTable, Map<string, unknown>>();

  private readonly store: MemoryStore;
  readonly orgId: string;

  constructor(store: MemoryStore, orgId: string) {
    this.store = store;
    this.orgId = orgId;
  }

  get dirty(): boolean {
    for (const entries of this.overlay.values()) if (entries.size > 0) return true;
    return false;
  }

  async get<T>(table: TenantTable, id: string): Promise<T | null> {
    const pending = this.overlay.get(table)?.get(id);
    if (pending === TOMBSTONE) return null;
    if (pending !== undefined) return clone(pending as T);
    return this.store.get<T>(table, this.orgId, id);
  }

  async list<T>(table: TenantTable): Promise<T[]> {
    const ordered = new Map<string, T>();
    for (const doc of await this.store.listRaw<T>(table, this.orgId)) ordered.set(doc.id, doc.data);
    for (const [id, value] of this.overlay.get(table) ?? []) {
      if (value === TOMBSTONE) ordered.delete(id);
      else ordered.set(id, value as T);
    }
    return [...ordered.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, data]) => clone(data));
  }

  put<T>(table: TenantTable, id: string, value: T): void {
    if (!this.overlay.has(table)) this.overlay.set(table, new Map());
    this.overlay.get(table)!.set(id, clone(value));
  }

  remove(table: TenantTable, id: string): void {
    if (!this.overlay.has(table)) this.overlay.set(table, new Map());
    this.overlay.get(table)!.set(id, TOMBSTONE);
  }

  async commit(): Promise<void> {
    this.store.applyOverlay(this.orgId, this.overlay);
  }
}

/** In-memory record store for tests, evals and demo mode. Same semantics as Neon, no network. */
export class MemoryStore implements RecordStore {
  private readonly tables = new Map<TenantTable, Map<string, Map<string, unknown>>>();
  private readonly principals = new Map<string, Principal>(); // key: `${orgId}:${id}`
  private readonly sessions = new Map<string, AuthSession>(); // key: tokenHash
  private readonly loginAttempts = new Map<string, LoginAttempt>(); // key: keyHash
  /** Test hook: simulate a crash between buffer and commit. */
  failNextCommit = false;

  private tableMap(table: TenantTable, orgId: string): Map<string, unknown> {
    let byOrg = this.tables.get(table);
    if (!byOrg) {
      byOrg = new Map();
      this.tables.set(table, byOrg);
    }
    let docs = byOrg.get(orgId);
    if (!docs) {
      docs = new Map();
      byOrg.set(orgId, docs);
    }
    return docs;
  }

  async get<T>(table: TenantTable, orgId: string, id: string): Promise<T | null> {
    const docs = this.tables.get(table)?.get(orgId);
    const value = docs?.get(id);
    return value === undefined ? null : clone(value as T);
  }

  async listRaw<T>(table: TenantTable, orgId: string): Promise<Array<{ id: string; data: T }>> {
    const docs = this.tables.get(table)?.get(orgId);
    if (!docs) return [];
    return [...docs.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([id, data]) => ({ id, data: clone(data as T) }));
  }

  async list<T>(table: TenantTable, orgId: string): Promise<T[]> {
    return (await this.listRaw<T>(table, orgId)).map((row) => row.data);
  }

  async put<T>(table: TenantTable, orgId: string, id: string, value: T): Promise<void> {
    this.tableMap(table, orgId).set(id, clone(value));
  }

  async remove(table: TenantTable, orgId: string, id: string): Promise<void> {
    this.tables.get(table)?.get(orgId)?.delete(id);
  }

  transaction(orgId: string): WriteTx {
    return new MemoryWriteTx(this, orgId);
  }

  applyOverlay(orgId: string, overlay: Map<TenantTable, Map<string, unknown>>): void {
    if (this.failNextCommit) {
      this.failNextCommit = false;
      throw new Error('Simulated crash before commit');
    }
    for (const [table, entries] of overlay) {
      const docs = this.tableMap(table, orgId);
      for (const [id, value] of entries) {
        if (value === TOMBSTONE) docs.delete(id);
        else docs.set(id, clone(value));
      }
    }
  }

  async getPrincipalByTokenHash(tokenHash: string): Promise<Principal | null> {
    for (const principal of this.principals.values()) {
      if (principal.tokenHash === tokenHash) return clone(principal);
    }
    return null;
  }

  async getPrincipal(orgId: string, id: string): Promise<Principal | null> {
    const principal = this.principals.get(`${orgId}:${id}`);
    return principal ? clone(principal) : null;
  }

  async putPrincipal(principal: Principal): Promise<void> {
    this.principals.set(`${principal.orgId}:${principal.id}`, clone(principal));
  }

  async listPrincipals(orgId: string): Promise<Principal[]> {
    return [...this.principals.values()].filter((p) => p.orgId === orgId).map(clone);
  }

  async putSession(session: AuthSession): Promise<void> {
    this.sessions.set(session.tokenHash, clone(session));
  }

  async getSessionByTokenHash(tokenHash: string): Promise<AuthSession | null> {
    const session = this.sessions.get(tokenHash);
    return session ? clone(session) : null;
  }

  async revokeSession(tokenHash: string, revokedAt: string): Promise<void> {
    const session = this.sessions.get(tokenHash);
    if (!session || session.revokedAt) return;
    this.sessions.set(tokenHash, clone({ ...session, revokedAt }));
  }

  async revokeSessionsForOrg(orgId: string, revokedAt: string): Promise<number> {
    let count = 0;
    for (const [tokenHash, session] of this.sessions) {
      if (session.orgId !== orgId || session.revokedAt) continue;
      this.sessions.set(tokenHash, clone({ ...session, revokedAt }));
      count += 1;
    }
    return count;
  }

  async deleteExpiredSessions(nowIso: string): Promise<number> {
    const nowMs = Date.parse(nowIso);
    let count = 0;
    for (const [tokenHash, session] of this.sessions) {
      if (Date.parse(session.expiresAt) <= nowMs) {
        this.sessions.delete(tokenHash);
        count += 1;
      }
    }
    return count;
  }

  async getLoginAttempt(keyHash: string): Promise<LoginAttempt | null> {
    const attempt = this.loginAttempts.get(keyHash);
    return attempt ? clone(attempt) : null;
  }

  async putLoginAttempt(attempt: LoginAttempt): Promise<void> {
    this.loginAttempts.set(attempt.keyHash, clone(attempt));
  }

  async deleteLoginAttempt(keyHash: string): Promise<void> {
    this.loginAttempts.delete(keyHash);
  }

  async deleteExpiredLoginAttempts(nowIso: string): Promise<number> {
    const cutoffMs = Date.parse(nowIso) - 24 * 60 * 60_000;
    let count = 0;
    for (const [keyHash, attempt] of this.loginAttempts) {
      if (Date.parse(attempt.updatedAt) <= cutoffMs) {
        this.loginAttempts.delete(keyHash);
        count += 1;
      }
    }
    return count;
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
    const orgs = new Set<string>();
    for (const byOrg of this.tables.values()) for (const orgId of byOrg.keys()) orgs.add(orgId);
    return [...orgs].sort();
  }
}
