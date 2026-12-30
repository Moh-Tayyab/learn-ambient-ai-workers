/**
 * Architecture check: enforces the rails that must hold as the project grows.
 * Run with `npm run check:architecture` (exits non-zero on any violation).
 *
 * Rules:
 *  1. Model provider calls (Workers AI binding .run, Cloudflare model URLs) live only in src/models/.
 *     Outbound tenant webhook HTTP is allowed only in src/delivery/transport.ts.
 *  2. Adapter classes are constructed only in src/worker.ts (composition root) or src/models/.
 *  3. Duties (except engine orchestration), inbox, policy, records, triggers, identity, sources,
 *     money and crypto never import src/models/ — they cannot call a model by accident.
 *  4. Sandbox tables are written only by src/policy/sandbox-actions.ts.
 *  5. Sandbox side-effecting methods are called only by src/policy/approvals.ts.
 *  6. Provider tokens/credentials are referenced only in the vault, identity provisioning and worker env.
 *  7. Fixtures are synthetic and secret-free: example domains only, no credential shapes.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { scanForCredentialShapes } from '../src/identity/keys.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SRC = join(ROOT, 'src');
const FIXTURES = join(ROOT, 'fixtures');
const extraFileIndex = process.argv.indexOf('--extra-file');
const EXTRA_FILE = extraFileIndex >= 0 ? resolve(process.argv[extraFileIndex + 1] ?? '') : null;

function walk(dir: string, filter: (path: string) => boolean): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full, filter));
    else if (filter(full)) out.push(full);
  }
  return out.sort();
}

const rel = (path: string): string => relative(ROOT, path).split(sep).join('/');
const srcFiles = walk(SRC, (p) => p.endsWith('.ts'));
const srcSet = new Set(srcFiles.map(rel));
const externalScanFiles = [
  ...srcFiles,
  ...(existsSync(join(ROOT, 'sources', 'src')) ? walk(join(ROOT, 'sources', 'src'), (p) => p.endsWith('.ts')) : []),
  ...(EXTRA_FILE && existsSync(EXTRA_FILE) ? [EXTRA_FILE] : []),
];

interface Violation {
  file: string;
  line: number;
  message: string;
  excerpt: string;
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

function scanLines(file: string, text: string, pattern: RegExp, message: string, skip?: (line: string) => boolean): Violation[] {
  const violations: Violation[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (skip && skip(line)) continue;
    if (pattern.test(line)) {
      violations.push({ file, line: i + 1, message, excerpt: line.trim().slice(0, 140) });
    }
  }
  return violations;
}

function isUnder(relPath: string, prefix: string): boolean {
  return relPath === prefix || relPath.startsWith(`${prefix}/`);
}

function importSpecifiers(text: string): Array<{ specifier: string; index: number }> {
  const out: Array<{ specifier: string; index: number }> = [];
  const regex = /(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g;
  for (const match of text.matchAll(regex)) {
    out.push({ specifier: match[1]!, index: match.index ?? 0 });
  }
  return out;
}

function rule(id: string, description: string, violations: Violation[], extra?: string): boolean {
  if (violations.length === 0) {
    console.log(`PASS  ${id} — ${description}${extra ? ` (${extra})` : ''}`);
    return true;
  }
  console.log(`FAIL  ${id} — ${description}`);
  for (const v of violations) {
    console.log(`      ${v.file}:${v.line}  ${v.message}${v.excerpt ? `\n        > ${v.excerpt}` : ''}`);
  }
  return false;
}

let ok = true;

// ---------------------------------------------------------------------------
// Rule 0: external model clients are imported only under src/models/ (all spellings)
// ---------------------------------------------------------------------------
{
  const modelClient = /^(?:@earendil-works\/pi-ai(?:\/.*)?|openai(?:\/.*)?|@anthropic-ai\/sdk(?:\/.*)?|@ai-sdk\/.*|ai|@google\/genai(?:\/.*)?|@google\/generative-ai(?:\/.*)?|groq-sdk(?:\/.*)?|@mistralai\/mistralai(?:\/.*)?|workers-ai-provider(?:\/.*)?)$/;
  const importPattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"]([^'"]+)['"]/g;
  const violations: Violation[] = [];
  let checked = 0;
  for (const abs of externalScanFiles) {
    const file = abs.startsWith(ROOT + sep) ? rel(abs) : abs;
    if (isUnder(file, 'src/models')) continue;
    checked += 1;
    const text = readFileSync(abs, 'utf8');
    for (const match of text.matchAll(importPattern)) {
      const specifier = match[1] ?? '';
      if (!modelClient.test(specifier)) continue;
      const line = lineOf(text, match.index ?? 0);
      violations.push({
        file,
        line,
        message: `imports model client '${specifier}' outside src/models/`,
        excerpt: text.split('\n')[line - 1]?.trim().slice(0, 140) ?? '',
      });
    }
  }
  ok = rule('model-clients-only-in-models', 'no model client import (from, import(), require, either quote style) outside src/models/', violations, `${checked} source files checked`) && ok;
}

// ---------------------------------------------------------------------------
// Rule 1 + 2: provider mechanics and adapter construction
// ---------------------------------------------------------------------------
{
  const violations: Violation[] = [];
  const allowed = (file: string): boolean => isUnder(file, 'src/models');
  for (const abs of srcFiles) {
    const file = rel(abs);
    if (allowed(file)) continue;
    const text = readFileSync(abs, 'utf8');
    const lines = text.split('\n');
    const httpTransportFile = file === 'src/delivery/transport.ts';
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      // Method declarations named fetch (Worker handlers / DO fetch) are not provider calls.
      if (/^\s*(?:async\s+)?fetch\s*\(/.test(line)) continue;
      // Hono's app.fetch(...) and Durable Object stub.fetch(...) are local runtime dispatch.
      if (/\.fetch\s*\(/.test(line) && !/globalThis\.fetch\s*\(/.test(line)) continue;
      const isFetchCall = /(?<![.\w])fetch\s*\(/.test(line) || /globalThis\.fetch\s*\(/.test(line);
      const isBindingRun = /\.run\s*\(/.test(line);
      const isProviderUrl = /gateway\.ai\.cloudflare\.com|api\.cloudflare\.com/.test(line);
      if (httpTransportFile) {
        if (isBindingRun || isProviderUrl) {
          violations.push({
            file,
            line: i + 1,
            message: 'provider binding/URL outside src/models/',
            excerpt: line.trim().slice(0, 140),
          });
        }
        continue;
      }
      if (isFetchCall || isBindingRun || isProviderUrl) {
        violations.push({
          file,
          line: i + 1,
          message: 'network/provider call outside allowed boundary (models use only the model port; outbound HTTP uses src/delivery/transport.ts)',
          excerpt: line.trim().slice(0, 140),
        });
      }
    }
  }
  ok = rule('provider-calls-only-in-models', 'no fetch / AI binding .run / Cloudflare model URL outside src/models/', violations, `${srcFiles.length} source files scanned`) && ok;
}
{
  const violations: Violation[] = [];
  for (const abs of srcFiles) {
    const file = rel(abs);
    if (isUnder(file, 'src/models') || file === 'src/worker.ts') continue;
    const text = readFileSync(abs, 'utf8');
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (/new\s+(?:WorkersAIAdapter|AiGatewayAdapter|ScriptedAdapter)\b/.test(line) || /env\.AI\b/.test(line)) {
        violations.push({
          file,
          line: i + 1,
          message: 'adapter construction / AI binding access belongs in src/worker.ts (composition root)',
          excerpt: line.trim().slice(0, 140),
        });
      }
    }
  }
  ok = rule('adapter-composition-root', 'adapters are constructed only in src/worker.ts and src/models/', violations) && ok;
}

// ---------------------------------------------------------------------------
// Rule 3: model imports in non-engine modules
// ---------------------------------------------------------------------------
{
  const violations: Violation[] = [];
  const noModelImport = (file: string): boolean => {
    if (isUnder(file, 'src/models')) return false;
    if (file === 'src/duties/engine.ts' || file === 'src/worker.ts') return false;
    return isUnder(file, 'src/inbox') || isUnder(file, 'src/policy') || isUnder(file, 'src/records') || isUnder(file, 'src/triggers') || isUnder(file, 'src/identity') || isUnder(file, 'src/sources') || isUnder(file, 'src/money') || file === 'src/crypto.ts' || (isUnder(file, 'src/duties') && file !== 'src/duties/engine.ts');
  };
  let checked = 0;
  for (const abs of srcFiles) {
    const file = rel(abs);
    if (!noModelImport(file)) continue;
    checked += 1;
    const text = readFileSync(abs, 'utf8');
    for (const { specifier, index } of importSpecifiers(text)) {
      const target = specifier.startsWith('.') ? rel(resolve(dirname(abs), specifier)) : '';
      if (isUnder(target, 'src/models') || specifier.includes('/models/')) {
        violations.push({
          file,
          line: lineOf(text, index),
          message: `imports ${specifier} — only src/duties/engine.ts and src/worker.ts may reach the model layer`,
          excerpt: text.split('\n')[lineOf(text, index) - 1]?.trim().slice(0, 140) ?? '',
        });
      }
    }
  }
  ok = rule('models-only-via-port', 'inbox/policy/records/triggers/identity/sources/money/duties helpers do not import src/models/', violations, `${checked} files checked`) && ok;
}

// ---------------------------------------------------------------------------
// Rule 4: sandbox tables written only in sandbox-actions.ts
// ---------------------------------------------------------------------------
{
  const violations: Violation[] = [];
  const tables = /['"](?:sandbox_messages|sandbox_payments|sandbox_payment_runs|sandbox_run_changes|sandbox_receipts)['"]/;
  const allowed = new Set(['src/policy/sandbox-actions.ts', 'src/records/store.ts']);
  for (const abs of srcFiles) {
    const file = rel(abs);
    if (allowed.has(file)) continue;
    const text = readFileSync(abs, 'utf8');
    for (const match of text.matchAll(new RegExp(tables.source, 'g'))) {
      violations.push({
        file,
        line: lineOf(text, match.index ?? 0),
        message: 'references a sandbox table outside src/policy/sandbox-actions.ts',
        excerpt: text.split('\n')[lineOf(text, match.index ?? 0) - 1]?.trim().slice(0, 140) ?? '',
      });
    }
  }
  ok = rule('sandbox-tables-encapsulated', 'sandbox_* tables are touched only by src/policy/sandbox-actions.ts', violations) && ok;
}

// ---------------------------------------------------------------------------
// Rule 5: sandbox side-effecting calls only through approvals
// ---------------------------------------------------------------------------
{
  const violations: Violation[] = [];
  const allowed = new Set(['src/policy/sandbox-actions.ts', 'src/policy/approvals.ts']);
  const pattern = /\.(?:sendReply|payInvoice|changePaymentRun|seedPaymentRun)\s*\(/;
  for (const abs of srcFiles) {
    const file = rel(abs);
    if (allowed.has(file)) continue;
    const text = readFileSync(abs, 'utf8');
    for (const match of text.matchAll(new RegExp(pattern.source, 'g'))) {
      violations.push({
        file,
        line: lineOf(text, match.index ?? 0),
        message: 'calls a sandbox side-effecting method directly; go through src/policy/approvals.ts',
        excerpt: text.split('\n')[lineOf(text, match.index ?? 0) - 1]?.trim().slice(0, 140) ?? '',
      });
    }
  }
  ok = rule('sandbox-effects-via-approvals', 'sendReply/payInvoice/changePaymentRun are invoked only by src/policy/approvals.ts', violations) && ok;
}

// ---------------------------------------------------------------------------
// Rule 6: secrets and credential references
// ---------------------------------------------------------------------------
{
  const violations: Violation[] = [];
  const secretRefs = /['"](?:WORKERS_AI_TOKEN|AI_GATEWAY_TOKEN|DATABASE_URL)['"]/;
  const allowed = new Set(['src/identity/keys.ts', 'src/duties/engine.ts', 'src/worker.ts']);
  for (const abs of srcFiles) {
    const file = rel(abs);
    const text = readFileSync(abs, 'utf8');
    if (/process\.env/.test(text)) {
      for (const match of text.matchAll(/process\.env/g)) {
        violations.push({
          file,
          line: lineOf(text, match.index ?? 0),
          message: 'process.env is not used in worker code; secrets arrive through EnvVault at call time',
          excerpt: text.split('\n')[lineOf(text, match.index ?? 0) - 1]?.trim().slice(0, 140) ?? '',
        });
      }
    }
    if (allowed.has(file)) continue;
    for (const match of text.matchAll(new RegExp(secretRefs.source, 'g'))) {
      violations.push({
        file,
        line: lineOf(text, match.index ?? 0),
        message: 'secret env name referenced outside the vault/worker boundary',
        excerpt: text.split('\n')[lineOf(text, match.index ?? 0) - 1]?.trim().slice(0, 140) ?? '',
      });
    }
  }
  ok = rule('secrets-through-vault', 'secret env names appear only in EnvVault, identity provisioning and worker env wiring; no process.env in src/', violations) && ok;
}

// ---------------------------------------------------------------------------
// Rule 7: fixtures are synthetic and secret-free
// ---------------------------------------------------------------------------
{
  const violations: Violation[] = [];
  const fixtureFiles = [
    ...walk(FIXTURES, (p) => p.endsWith('.yaml') || p.endsWith('.yml') || p.endsWith('.json')),
    ...walk(join(SRC, 'sources'), (p) => p.endsWith('fixture-data.generated.ts')),
  ];
  const badDomain = /@(?:[A-Za-z0-9-]+\.)*(?:gmail|yahoo|hotmail|outlook|icloud|protonmail|live|aol)\.com\b/i;
  const emailRegex = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  const providedDomain = /\.example\.(?:com|org|net)$|^example\.(?:com|org|net)$/i;
  let emailCount = 0;
  for (const abs of fixtureFiles) {
    const file = rel(abs);
    const text = readFileSync(abs, 'utf8');
    const shapes = scanForCredentialShapes(text);
    if (shapes.length > 0) {
      violations.push({ file, line: 1, message: `credential shape in fixture: ${shapes.join(', ')}`, excerpt: '' });
    }
    for (const match of text.matchAll(/(?:sk-|AKIA|ghp_|AIza)[A-Za-z0-9_-]{12,}/g)) {
      violations.push({
        file,
        line: lineOf(text, match.index ?? 0),
        message: 'looks like a real provider key in fixture data',
        excerpt: match[0]!.slice(0, 16) + '…',
      });
    }
    for (const match of text.matchAll(emailRegex)) {
      emailCount += 1;
      const email = match[0];
      const domain = email.slice(email.indexOf('@') + 1);
      if (badDomain.test(email) || !providedDomain.test(domain)) {
        violations.push({
          file,
          line: lineOf(text, match.index ?? 0),
          message: `non-synthetic email domain in fixture: ${domain}`,
          excerpt: email,
        });
      }
    }
  }
  for (const line of readFileSync(join(SRC, 'sources', 'fixture-data.generated.ts'), 'utf8').split('\n')) {
    if (/@gmail\.com|@yahoo\.com|@hotmail\.com|@outlook\.com/i.test(line)) {
      violations.push({ file: 'src/sources/fixture-data.generated.ts', line: 1, message: 'personal email domain in generated fixtures', excerpt: line.trim().slice(0, 120) });
    }
  }
  ok = rule('fixtures-synthetic', 'fixtures use reserved example domains only and contain no credential shapes', violations, `${fixtureFiles.length} fixture files, ${emailCount} emails checked`) && ok;
}

// ---------------------------------------------------------------------------
// Extra inventory: make sure the files the rules depend on actually exist.
// ---------------------------------------------------------------------------
{
  const violations: Violation[] = [];
  const required = [
    'src/models/port.ts',
    'src/models/adapters.ts',
    'src/policy/sandbox-actions.ts',
    'src/policy/approvals.ts',
    'src/duties/engine.ts',
    'src/inbox/service.ts',
    'src/inbox/web.ts',
    'src/worker.ts',
  ];
  for (const file of required) {
    if (!srcSet.has(file)) violations.push({ file, line: 0, message: 'required module is missing', excerpt: '' });
  }
  ok = rule('required-modules', 'model port, sandbox, approvals, engine, inbox and worker modules are present', violations) && ok;
}

console.log('');
console.log(ok ? 'Architecture check passed.' : 'ARCHITECTURE CHECK FAILED');
if (!ok) process.exitCode = 1;
