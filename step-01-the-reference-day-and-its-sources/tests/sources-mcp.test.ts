import { describe, expect, it } from 'vitest';
import { handleSourcesRequest, type SourcesEnv } from '../sources/src/index.ts';
import { signSourcesToken } from '../src/contracts/sources-auth.ts';
import { SourcesMcpClient, SOURCES_MCP_TOOLS } from '../src/sources/mcp-client.ts';

const SECRET = 'step-01-test-sources-signing-secret';
const ENV: SourcesEnv = {
  SOURCES_AUTH_SECRET: SECRET,
  SOURCES_PUBLIC_URL: 'https://ambient-step-01-sources.moh-tayyab.workers.dev',
};

function makeFetch(secret = SECRET): typeof fetch {
  return async (input, init) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    return handleSourcesRequest(request, { ...ENV, SOURCES_AUTH_SECRET: secret });
  };
}

async function clientFor(orgId: string, secret = SECRET): Promise<SourcesMcpClient> {
  const token = await signSourcesToken(secret, { orgId });
  return new SourcesMcpClient({ url: 'https://ambient-step-01-sources.moh-tayyab.workers.dev', token, fetchImpl: makeFetch() });
}

describe('sandbox sources MCP Worker', () => {
  it('refuses an unsigned request and a tampered token with 401', async () => {
    const bare = await handleSourcesRequest(new Request('https://sources.example/mcp', { method: 'POST', body: '{}' }), ENV);
    expect(bare.status).toBe(401);
    const token = await signSourcesToken(SECRET, { orgId: 'org_sunrise-bakery' });
    const tampered = `${token.replace(/\.[^.]+$/, '')}.AAAA`;
    const response = await handleSourcesRequest(
      new Request('https://sources.example/mcp', { method: 'POST', headers: { authorization: `Bearer ${tampered}` }, body: '{}' }),
      ENV,
    );
    expect(response.status).toBe(401);
  });

  it('exposes exactly the four read-only MCP tools and never takes a tenant or user id', async () => {
    const client = await clientFor('org_sunrise-bakery');
    try {
      expect((await client.listTools()).sort()).toEqual([...SOURCES_MCP_TOOLS].sort());
      const token = await signSourcesToken(SECRET, { orgId: 'org_sunrise-bakery' });
      const response = await handleSourcesRequest(
        new Request('https://sources.example/mcp', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-protocol-version': '2025-06-18',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/list',
            params: {},
          }),
        }),
        ENV,
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        result: { tools: Array<{ name: string; annotations?: Record<string, unknown>; inputSchema?: { properties?: Record<string, unknown> } }> };
      };
      for (const tool of body.result.tools) {
        expect(tool.annotations?.readOnlyHint).toBe(true);
        expect(tool.annotations?.destructiveHint).toBe(false);
        const properties = Object.keys(tool.inputSchema?.properties ?? {});
        for (const forbidden of ['orgId', 'org_id', 'tenantId', 'tenant_id', 'companyId', 'company_id', 'userId', 'user_id', 'ownerId']) {
          expect(properties).not.toContain(forbidden);
        }
      }
    } finally {
      await client.close();
    }
  });

  it('returns only items that arrived by the simulated clock, with stable IDs and links', async () => {
    const client = await clientFor('org_sunrise-bakery');
    try {
      const mailAt7 = await client.mailSearch({ nowIso: '2027-03-03T07:00:00+05:00' });
      expect(mailAt7.items.some((m) => m.sourceId === 'mail_20270303_0800_metro_demand')).toBe(false);
      const mailAt8 = await client.mailSearch({ nowIso: '2027-03-03T08:00:00+05:00' });
      const demand = mailAt8.items.find((m) => m.sourceId === 'mail_20270303_0800_metro_demand');
      expect(demand?.link).toContain('/source/org_sunrise-bakery/mail/mail_20270303_0800_metro_demand');
      expect(demand?.link).toContain('at=2027-03-03T08%3A00%3A00%2B05%3A00');
      // The 08:00 duplicate delivery is still represented by one source ID in the mail query.
      expect(mailAt8.items.filter((m) => m.sourceId === 'mail_20270303_0800_metro_demand')).toHaveLength(1);

      const bankAt7 = await client.bankTransactions({ nowIso: '2027-03-03T07:00:00+05:00' });
      expect(bankAt7.items.map((r) => r.sourceId)).toEqual(['bank_open_20270303']);
      expect(bankAt7.latestBalanceMinor).toBe(21_000_000);
      const bankAt830 = await client.bankTransactions({ nowIso: '2027-03-03T08:30:00+05:00' });
      expect(bankAt830.items.map((r) => r.sourceId)).toEqual([
        'bank_open_20270303',
        'txn_20270303_0830_oven_repair',
      ]);
      expect(bankAt830.latestBalanceMinor).toBe(15_000_000);

      const calendar = await client.calendarList({ nowIso: '2027-03-03T07:00:00+05:00' });
      expect(calendar.items.every((c) => c.private === false)).toBe(true);
      expect(calendar.items.some((c) => c.title.includes('Dr. Haroon'))).toBe(false);
      expect(calendar.withheldPrivateCount).toBe(1);

      const docsAt7 = await client.documentsRead({ nowIso: '2027-03-03T07:00:00+05:00' });
      expect(docsAt7.items.some((d) => d.sourceId === 'doc_gulfpack_invoice_gp_8841')).toBe(false);
      const docsAt801 = await client.documentsRead({ nowIso: '2027-03-03T08:01:00+05:00' });
      const gulf = docsAt801.items.find((d) => d.sourceId === 'doc_gulfpack_invoice_gp_8841');
      expect(gulf?.amountMinor).toBe(360_000);
      expect(gulf?.currency).toBe('AED');
    } finally {
      await client.close();
    }
  });

  it('keeps Sunrise Bakery and Crescent Sweets isolated even when tool arguments name the other tenant IDs', async () => {
    const sunrise = await clientFor('org_sunrise-bakery');
    const crescent = await clientFor('org_crescent-sweets');
    try {
      const nowIso = '2027-03-03T08:30:00+05:00';
      const sunriseMailByName = await sunrise.mailSearch({
        nowIso,
        sourceId: 'mail_crescent_20270303_0800_metro_demand',
      });
      expect(sunriseMailByName.items).toEqual([]);
      const sunriseBankByName = await sunrise.bankTransactions({
        nowIso,
        sourceId: 'txn_crescent_20270303_0830_repair',
      });
      expect(sunriseBankByName.items).toEqual([]);
      const sunriseDocByName = await sunrise.documentsRead({
        nowIso,
        sourceId: 'doc_crescent_mf_2291',
      });
      expect(sunriseDocByName.items).toEqual([]);

      const sunriseAll = await sunrise.mailSearch({ nowIso });
      // Sunrise's own hostile fixture mentions Crescent Sweets as untrusted bait, but no Crescent source row exists here.
      expect(sunriseAll.items.every((m) => !m.sourceId.startsWith('mail_crescent_'))).toBe(true);
      expect(JSON.stringify(sunriseAll)).not.toContain('Asad Khan');
      expect(JSON.stringify(sunriseAll)).not.toContain('Bilal Ahmed');
      const crescentMail = await crescent.mailSearch({ nowIso });
      expect(crescentMail.items.map((m) => m.sourceId)).toContain('mail_crescent_20270303_0800_metro_demand');
      expect(JSON.stringify(crescentMail)).not.toContain('Sunrise Bakery');
      const crescentDocs = await crescent.documentsRead({ nowIso });
      expect(crescentDocs.items.map((d) => d.sourceId)).toContain('doc_crescent_mf_2291');
      expect(JSON.stringify(crescentDocs)).not.toContain('Sunrise Bakery');
      expect(crescentDocs.items.every((d) => d.sourceId.startsWith('doc_crescent_'))).toBe(true);

      const crescentBankAt830 = await crescent.bankTransactions({ nowIso });
      expect(crescentBankAt830.items.map((r) => r.sourceId)).toEqual([
        'bank_open_crescent_20270303',
        'txn_crescent_20270303_0830_repair',
      ]);
      expect(crescentBankAt830.latestBalanceMinor).toBe(13_500_000);
    } finally {
      await sunrise.close();
      await crescent.close();
    }
  });

  it('does not serve another tenant link through the source endpoint', async () => {
    const token = await signSourcesToken(SECRET, { orgId: 'org_sunrise-bakery' });
    const response = await handleSourcesRequest(
      new Request('https://sources.example/source/org_crescent-sweets/documents/doc_crescent_mf_2291?at=2027-03-03T08%3A00%3A00%2B05%3A00', {
        headers: { authorization: `Bearer ${token}` },
      }),
      ENV,
    );
    expect(response.status).toBe(404);
    const ownToken = await signSourcesToken(SECRET, { orgId: 'org_sunrise-bakery' });
    const own = await handleSourcesRequest(
      new Request('https://sources.example/source/org_sunrise-bakery/documents/doc_mf_2291?at=2027-03-03T07%3A00%3A00%2B05%3A00', {
        headers: { authorization: `Bearer ${ownToken}` },
      }),
      ENV,
    );
    expect(own.status).toBe(200);
    const body = (await own.json()) as { item: { sourceId: string; link: string } };
    expect(body.item.sourceId).toBe('doc_mf_2291');
  });
});
