import type { AuthSession, LoginAttempt, Principal } from '../contracts/identity.ts';
import type { RecordStore } from '../records/store.ts';
import { randomId, sha256Hex } from '../crypto.ts';
import { AuthSessionSchema, PrincipalSchema } from '../contracts/identity.ts';

export const SESSION_COOKIE = 'ld_session';
export const SESSION_TTL_MS = 8 * 60 * 60_000;

export async function hashToken(token: string): Promise<string> {
  return sha256Hex(token);
}

function randomToken(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `${prefix}_${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Deterministic synthetic bearer tokens for demo/eval mode. Production tokens are injected secrets. */
export function demoTokensForOrg(orgId: string): { owner: string; accountant: string; viewer: string } {
  return {
    owner: `tok_${orgId}_owner_demo`,
    accountant: `tok_${orgId}_accountant_demo`,
    viewer: `tok_${orgId}_viewer_demo`,
  };
}

export async function buildPrincipals(
  customer: { orgId: string; owner: { id: string; name: string; email: string }; accountant: { id: string; name: string; email: string } },
  tokens: { owner: string; accountant: string; viewer: string },
): Promise<Principal[]> {
  const slug = customer.orgId.replace(/^org_/, '');
  return [
    PrincipalSchema.parse({
      id: customer.owner.id,
      orgId: customer.orgId,
      name: customer.owner.name,
      email: customer.owner.email,
      role: 'owner',
      tokenHash: await hashToken(tokens.owner),
    }),
    PrincipalSchema.parse({
      id: customer.accountant.id,
      orgId: customer.orgId,
      name: customer.accountant.name,
      email: customer.accountant.email,
      role: 'accountant',
      tokenHash: await hashToken(tokens.accountant),
    }),
    PrincipalSchema.parse({
      id: `usr_viewer_${slug}`,
      orgId: customer.orgId,
      name: 'Read Only Viewer',
      email: `viewer@${slug}.example.com`,
      role: 'viewer',
      tokenHash: await hashToken(tokens.viewer),
    }),
  ];
}

function isRevokedOrExpired(instant: string | undefined, nowMs: number): boolean {
  return instant !== undefined && Date.parse(instant) <= nowMs;
}

/**
 * Resolves a bearer token to a principal from the business record. The tenant comes only
 * from this principal; no request parameter can choose a company.
 */
export async function authenticateBearer(
  store: RecordStore,
  authorizationHeader: string | null | undefined,
  nowIso?: string,
): Promise<Principal | null> {
  if (!authorizationHeader) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  if (!match) return null;
  const tokenHash = await hashToken(match[1]!);
  const principal = await store.getPrincipalByTokenHash(tokenHash);
  if (!principal) return null;
  const nowMs = nowIso ? Date.parse(nowIso) : Date.now();
  if (isRevokedOrExpired(principal.revokedAt, nowMs)) return null;
  return principal;
}

/** CSRF token derived from the opaque session cookie; only its hash is stored. */
export async function csrfTokenForSession(sessionToken: string): Promise<string> {
  return sha256Hex(`csrf:${sessionToken}`);
}

/**
 * Issues an opaque browser session after a token+email login. Only the SHA-256 hashes of
 * the session token and derived CSRF token are saved in the record.
 */
export async function createSession(
  store: RecordStore,
  principal: Principal,
  nowIso: string,
  options?: { ttlMs?: number },
): Promise<{ session: AuthSession; sessionToken: string; csrfToken: string }> {
  const sessionToken = randomToken('ld_sess');
  const csrfToken = await csrfTokenForSession(sessionToken);
  const nowMs = Date.parse(nowIso);
  const ttlMs = options?.ttlMs ?? SESSION_TTL_MS;
  const session = AuthSessionSchema.parse({
    id: randomId('ses'),
    orgId: principal.orgId,
    principalId: principal.id,
    tokenHash: await hashToken(sessionToken),
    csrfTokenHash: await hashToken(csrfToken),
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + ttlMs).toISOString(),
  });
  await store.putSession(session);
  return { session, sessionToken, csrfToken };
}

/** Resolves a session cookie token to its still-active principal. */
export async function authenticateSession(
  store: RecordStore,
  sessionToken: string,
  nowIso = new Date().toISOString(),
): Promise<{ principal: Principal; session: AuthSession } | null> {
  const tokenHash = await hashToken(sessionToken);
  const session = await store.getSessionByTokenHash(tokenHash);
  if (!session) return null;
  const nowMs = Date.parse(nowIso);
  if (isRevokedOrExpired(session.expiresAt, nowMs)) return null;
  if (isRevokedOrExpired(session.revokedAt, nowMs)) return null;
  const principal = await store.getPrincipal(session.orgId, session.principalId);
  if (!principal) return null;
  if (isRevokedOrExpired(principal.revokedAt, nowMs)) return null;
  if (principal.orgId !== session.orgId || principal.id !== session.principalId) return null;
  return { principal, session };
}

export async function verifyCsrf(session: AuthSession, provided: string | null | undefined): Promise<boolean> {
  if (!provided) return false;
  const hash = await hashToken(provided);
  return safeEqual(hash, session.csrfTokenHash);
}

export function parseCookie(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {
      const value = part.slice(eq + 1).trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

export function sessionCookieHeader(sessionToken: string, options: { secure: boolean; maxAgeSeconds?: number }): string {
  const maxAge = options.maxAgeSeconds ?? Math.floor(SESSION_TTL_MS / 1000);
  return `${SESSION_COOKIE}=${sessionToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${options.secure ? '; Secure' : ''}`;
}

export function clearSessionCookieHeader(options: { secure: boolean }): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${options.secure ? '; Secure' : ''}`;
}

export interface LoginRateLimitPolicy {
  windowMs: number;
  lockMs: number;
  maxFailuresPerPair: number;
  maxFailuresPerIp: number;
}

/** Failed sign-in policy: 5 tries per IP+email pair, 30 per IP, both in 15-minute windows. */
export const DEFAULT_LOGIN_RATE_LIMIT: LoginRateLimitPolicy = {
  windowMs: 15 * 60_000,
  lockMs: 15 * 60_000,
  maxFailuresPerPair: 5,
  maxFailuresPerIp: 30,
};

export interface LoginRateLimitKeys {
  pairKey: string;
  ipKey: string;
}

export async function loginRateLimitKeys(ip: string, email: string): Promise<LoginRateLimitKeys> {
  const normalizedIp = ip.trim() || 'unknown';
  const normalizedEmail = email.trim().toLowerCase();
  return {
    pairKey: `pair:${await sha256Hex(`${normalizedIp}\n${normalizedEmail}`)}`,
    ipKey: `ip:${await sha256Hex(normalizedIp)}`,
  };
}

export type LoginRateLimitCheck =
  | ({ allowed: true } & LoginRateLimitKeys)
  | ({ allowed: false; retryAfterSeconds: number } & LoginRateLimitKeys);

/** Returns whether a sign-in attempt may proceed; counters are stored as keyed hashes. */
export async function checkLoginRateLimit(
  store: RecordStore,
  ip: string,
  email: string,
  nowIso: string,
  policy: LoginRateLimitPolicy = DEFAULT_LOGIN_RATE_LIMIT,
): Promise<LoginRateLimitCheck> {
  const keys = await loginRateLimitKeys(ip, email);
  const [pair, ipAttempt] = await Promise.all([
    store.getLoginAttempt(keys.pairKey),
    store.getLoginAttempt(keys.ipKey),
  ]);
  const nowMs = Date.parse(nowIso);
  let lockedUntilMs = 0;
  for (const attempt of [pair, ipAttempt]) {
    if (!attempt?.lockedUntil) continue;
    const until = Date.parse(attempt.lockedUntil);
    if (until > nowMs) lockedUntilMs = Math.max(lockedUntilMs, until);
  }
  if (lockedUntilMs > nowMs) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((lockedUntilMs - nowMs) / 1000)),
      ...keys,
    };
  }
  return { allowed: true, ...keys };
}

async function bumpLoginAttempt(
  store: RecordStore,
  keyHash: string,
  nowMs: number,
  windowMs: number,
  maxFailures: number,
  lockMs: number,
): Promise<void> {
  const existing = await store.getLoginAttempt(keyHash);
  let attempts = 0;
  let windowStartMs = nowMs;
  if (existing) {
    const existingWindowStartMs = Date.parse(existing.windowStart);
    const lockExpired = existing.lockedUntil ? Date.parse(existing.lockedUntil) <= nowMs : false;
    if (nowMs - existingWindowStartMs < windowMs && !lockExpired) {
      attempts = existing.attempts;
      windowStartMs = existingWindowStartMs;
    }
  }
  attempts += 1;
  const lockedUntil = attempts >= maxFailures ? new Date(nowMs + lockMs).toISOString() : undefined;
  const attempt: LoginAttempt = {
    keyHash,
    attempts,
    windowStart: new Date(windowStartMs).toISOString(),
    ...(lockedUntil ? { lockedUntil } : {}),
    updatedAt: new Date(nowMs).toISOString(),
  };
  await store.putLoginAttempt(attempt);
}

/** Records a failed sign-in against the IP+email pair and the client IP. */
export async function recordLoginFailure(
  store: RecordStore,
  keys: LoginRateLimitKeys,
  nowIso: string,
  policy: LoginRateLimitPolicy = DEFAULT_LOGIN_RATE_LIMIT,
): Promise<void> {
  const nowMs = Date.parse(nowIso);
  await Promise.all([
    bumpLoginAttempt(store, keys.pairKey, nowMs, policy.windowMs, policy.maxFailuresPerPair, policy.lockMs),
    bumpLoginAttempt(store, keys.ipKey, nowMs, policy.windowMs, policy.maxFailuresPerIp, policy.lockMs),
  ]);
}

/** A successful login clears only that IP+email pair; IP-wide throttling remains in force. */
export async function clearLoginPair(store: RecordStore, pairKey: string): Promise<void> {
  await store.deleteLoginAttempt(pairKey);
}

export interface RequestAuth {
  principal: Principal;
  method: 'bearer' | 'session';
  session?: AuthSession;
  sessionToken?: string;
}

/**
 * Authenticates an HTTP request by bearer token or browser session cookie. If an
 * Authorization header is present, only that header is considered (never a cookie fallback).
 */
export async function authenticateRequest(
  store: RecordStore,
  request: Request,
  nowIso = new Date().toISOString(),
): Promise<RequestAuth | null> {
  const authorization = request.headers.get('authorization');
  if (authorization) {
    const principal = await authenticateBearer(store, authorization, nowIso);
    return principal ? { principal, method: 'bearer' } : null;
  }
  const sessionToken = parseCookie(request.headers.get('cookie'), SESSION_COOKIE);
  if (!sessionToken) return null;
  const authenticated = await authenticateSession(store, sessionToken, nowIso);
  if (!authenticated) return null;
  return {
    principal: authenticated.principal,
    method: 'session',
    session: authenticated.session,
    sessionToken,
  };
}
