/**
 * Signed caller tokens for the sandbox sources Worker.
 * The tenant (organisation) is the only identity claim; no scenario, path or tool argument
 * can select another customer's data.
 */
export interface SourcesCaller {
  orgId: string;
  exp?: number;
}

const TOKEN_PREFIX = 'ldsrc.v1';

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((value.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return new Uint8Array(signature);
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

export async function signSourcesToken(secret: string, caller: SourcesCaller): Promise<string> {
  if (!secret) throw new Error('Sources signing secret is required.');
  const payload = base64UrlEncode(new TextEncoder().encode(JSON.stringify(caller)));
  const body = `${TOKEN_PREFIX}.${payload}`;
  const signature = base64UrlEncode(await hmac(secret, body));
  return `${body}.${signature}`;
}

export async function verifySourcesToken(
  token: string,
  secret: string,
  nowMs = Date.now(),
): Promise<SourcesCaller | null> {
  if (!secret || !token.startsWith(`${TOKEN_PREFIX}.`)) return null;
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [, version, payload, signature] = parts;
  if (version !== 'v1' || !payload || !signature) return null;
  const expected = await hmac(secret, `${TOKEN_PREFIX}.${payload}`);
  let supplied: Uint8Array;
  try {
    supplied = base64UrlDecode(signature);
  } catch {
    return null;
  }
  if (!constantTimeEqual(expected, supplied)) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(base64UrlDecode(payload))) as Partial<SourcesCaller>;
    if (typeof parsed.orgId !== 'string' || !/^org_[a-z0-9-]+$/.test(parsed.orgId)) return null;
    if (typeof parsed.exp === 'number' && parsed.exp * 1000 < nowMs) return null;
    return { orgId: parsed.orgId, ...(typeof parsed.exp === 'number' ? { exp: parsed.exp } : {}) };
  } catch {
    return null;
  }
}

export async function callerFromAuthorization(
  authorization: string | null,
  secret: string,
  nowMs = Date.now(),
): Promise<SourcesCaller | null> {
  if (!authorization || !authorization.startsWith('Bearer ')) return null;
  const token = authorization.slice('Bearer '.length).trim();
  if (!token) return null;
  return verifySourcesToken(token, secret, nowMs);
}

export const sourcesAuthInternals = { constantTimeEqual };
