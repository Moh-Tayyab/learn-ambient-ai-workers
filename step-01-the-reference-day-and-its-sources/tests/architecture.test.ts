import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));

describe('architecture check', () => {
  it('enforces provider isolation, sandbox encapsulation, vault-only secrets and synthetic fixtures', () => {
    const output = execFileSync(process.execPath, ['scripts/check-architecture.ts'], { cwd: root, encoding: 'utf8' });
    for (const rule of [
      'PASS  provider-calls-only-in-models',
      'PASS  adapter-composition-root',
      'PASS  models-only-via-port',
      'PASS  sandbox-tables-encapsulated',
      'PASS  sandbox-effects-via-approvals',
      'PASS  secrets-through-vault',
      'PASS  fixtures-synthetic',
      'Architecture check passed.',
    ]) {
      expect(output).toContain(rule);
    }
  });
});
