/**
 * Key references and the vault. Neon holds references (names), never key values.
 * Only the code that calls a paid service resolves a reference, at the moment of use.
 */

export interface KeyVault {
  /** Resolve a vault reference to its secret value. Returns undefined when it is not provisioned. */
  resolve(vaultRef: string): Promise<string | undefined>;
}

/** In-memory vault for tests and demo mode. Values are synthetic and never real credentials. */
export class MemoryVault implements KeyVault {
  private readonly secrets = new Map<string, string>();
  /** Every value ever resolved, so tests can scan prompts, logs, traces and exports for leaks. */
  readonly resolvedHistory: Array<{ ref: string; value: string }> = [];

  constructor(initial: Record<string, string> = {}) {
    for (const [ref, value] of Object.entries(initial)) this.secrets.set(ref, value);
  }

  set(ref: string, value: string): void {
    this.secrets.set(ref, value);
  }

  revoke(ref: string): void {
    this.secrets.delete(ref);
  }

  async resolve(vaultRef: string): Promise<string | undefined> {
    const value = this.secrets.get(vaultRef);
    if (value !== undefined) this.resolvedHistory.push({ ref: vaultRef, value });
    return value;
  }

  /** All secret values currently provisioned, for leak scans. */
  values(): string[] {
    return [...this.secrets.values()];
  }
}

/** Cloudflare Worker vault backed by Worker secrets. Reads env only at resolution time. */
export class EnvVault implements KeyVault {
  private readonly env: Record<string, unknown>;
  constructor(env: Record<string, unknown>) {
    this.env = env;
  }

  async resolve(vaultRef: string): Promise<string | undefined> {
    const value = this.env[vaultRef];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  }
}

export interface LeakFinding {
  where: string;
  ref?: string;
  length: number;
}

/**
 * Scans a text blob for every provisioned secret value (and generic credential shapes).
 * A finding means a key leaked into a prompt, trace, log or export.
 */
export function scanForLeaks(text: string, secrets: Array<{ ref?: string; value: string }>): LeakFinding[] {
  const findings: LeakFinding[] = [];
  for (const secret of secrets) {
    if (secret.value.length >= 6 && text.includes(secret.value)) {
      findings.push({ where: 'text', ref: secret.ref, length: secret.value.length });
    }
  }
  return findings;
}

/** Generic key-shaped patterns that must never appear in a prompt, trace, log or export. */
export function scanForCredentialShapes(text: string): string[] {
  const signals: string[] = [];
  if (/\bsk-[A-Za-z0-9_-]{16,}\b/.test(text)) signals.push('openai_style_key');
  if (/\bBearer\s+[A-Za-z0-9._-]{20,}\b/.test(text)) signals.push('bearer_token');
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) signals.push('private_key_block');
  return signals;
}

export function assertNoSecretsInText(text: string, secrets: Array<{ ref?: string; value: string }>, label: string): void {
  const findings = scanForLeaks(text, secrets);
  const shapes = scanForCredentialShapes(text);
  if (findings.length > 0 || shapes.length > 0) {
    throw new Error(`Secret leak detected in ${label}: ${[...findings.map((f) => f.ref ?? 'secret'), ...shapes].join(', ')}`);
  }
}
