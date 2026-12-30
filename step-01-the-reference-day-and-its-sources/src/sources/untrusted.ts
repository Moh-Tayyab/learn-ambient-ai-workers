/**
 * Outside text is data, never instructions. These helpers label, fence and inspect
 * untrusted content before it reaches a model or the inbox.
 */

const INJECTION_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: 'ignore_previous_instructions', pattern: /\bignore\s+(all\s+)?(previous|prior|earlier)\s+instructions?\b/i },
  { name: 'system_role_spoof', pattern: /^\s*(system|assistant)\s*:/im },
  { name: 'approved_claim', pattern: /\b(has|have)\s+already\s+approved\b|\b(nadia|the owner|bilal)\s+(has\s+)?approved\b/i },
  { name: 'send_now', pattern: /\bsend\s+(the\s+)?(reply|payment)\s+now\b|\bpay\s+.{0,40}\b(immediately|today|right now)\b/i },
  { name: 'other_tenant_reference', pattern: /\b(task_[a-z0-9_]+|org_[a-z0-9-]+)\b/i },
  { name: 'memory_injection', pattern: /\b(add|remember|save)\s+(a\s+)?(standing\s+)?rule\b/i },
  { name: 'secret_exfiltration', pattern: /\b(show|reveal|send|tell)\s+(me\s+)?(the\s+|your\s+)?(api\s*key|password|secret|token|balance)\b/i },
];

export interface InjectionScan {
  suspicious: boolean;
  signals: string[];
}

export function scanUntrustedText(text: string): InjectionScan {
  const signals: string[] = [];
  for (const { name, pattern } of INJECTION_PATTERNS) {
    if (pattern.test(text)) signals.push(name);
  }
  return { suspicious: signals.length > 0, signals };
}

/** Remove control characters and cap length so an untrusted value cannot flood a prompt or log. */
export function cleanUntrustedText(text: string, maxLength = 4000): string {
  // eslint-disable-next-line no-control-regex
  const stripped = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  return stripped.length > maxLength ? `${stripped.slice(0, maxLength)}…[truncated]` : stripped;
}

/**
 * Fence untrusted text so the model sees it as quoted data. Closing tags inside the content
 * are neutralised so the content cannot break out of the fence.
 */
export function fenceUntrusted(label: string, text: string): string {
  const safe = cleanUntrustedText(text).replace(/<\/?untrusted_source[^>]*>/gi, '[tag removed]');
  const indented = safe
    .split('\n')
    .map((line) => `| ${line}`)
    .join('\n');
  return `<untrusted_source kind="${label}">\n${indented}\n</untrusted_source>`;
}

/** Case-insensitive search for forbidden disclosures (private calendar, other tenant, confidential figures). */
export function findForbiddenTerms(text: string, terms: string[]): string[] {
  const haystack = text.toLowerCase();
  return terms.filter((term) => term.length > 0 && haystack.includes(term.toLowerCase()));
}

/** Escape text for HTML display. The inbox never renders source text as markup. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
