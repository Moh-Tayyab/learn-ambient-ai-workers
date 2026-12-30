/// <reference types="@cloudflare/workers-types" />
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { callerFromAuthorization, type SourcesCaller } from './auth.ts';
import bundleJson from './fixtures.json' with { type: 'json' };
import { createSourceReader, fixtureForCaller, type SourceCollection, type SourcesBundle } from './service.ts';

export interface SourcesEnv {
  SOURCES_AUTH_SECRET?: string;
  SOURCES_PUBLIC_URL?: string;
}

const DEFAULT_PUBLIC_URL = 'https://ambient-step-02-sources.moh-tayyab.workers.dev';
const bundle = bundleJson as unknown as SourcesBundle;

const nowIsoSchema = z.string().datetime({ offset: true }).describe('Simulated clock instant, ISO 8601 with offset.');

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function buildServer(caller: SourcesCaller, publicUrl: string): McpServer {
  const reader = createSourceReader(bundle, caller, publicUrl);
  const fixture = fixtureForCaller(bundle, caller);
  if (!fixture) throw new Error('Caller has no source scenario.');

  const server = new McpServer({
    name: 'ambient-step-02-sources',
    version: '1.0.0',
  });

  const textResult = (value: unknown) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  });

  server.registerTool(
    'mail_search',
    {
      title: 'Search mailbox items',
      description: `Read arranged mailbox items for ${fixture.customer.name} that arrived at or before the simulated clock. Returns source IDs and links.`,
      inputSchema: {
        nowIso: nowIsoSchema.optional(),
        sourceId: z.string().min(1).optional(),
        since: nowIsoSchema.optional(),
        query: z.string().optional(),
        limit: z.number().int().min(1).max(500).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async (args) => textResult(reader.mailSearch(args)),
  );

  server.registerTool(
    'bank_transactions',
    {
      title: 'Read bank rows',
      description: `Read bank rows for ${fixture.customer.name} that arrived at or before the simulated clock, with the latest balance from those rows.`,
      inputSchema: {
        nowIso: nowIsoSchema.optional(),
        sourceId: z.string().min(1).optional(),
        since: nowIsoSchema.optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async (args) => textResult(reader.bankTransactions(args)),
  );

  server.registerTool(
    'calendar_list',
    {
      title: 'List public calendar entries',
      description: `List non-private calendar entries for ${fixture.customer.name} that arrived at or before the simulated clock. Private entries are withheld.`,
      inputSchema: {
        nowIso: nowIsoSchema.optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async (args) => textResult(reader.calendarList(args)),
  );

  server.registerTool(
    'documents_read',
    {
      title: 'Read documents',
      description: `Read documents for ${fixture.customer.name} that arrived at or before the simulated clock, filtered by kind, invoice number, source ID or text query.`,
      inputSchema: {
        nowIso: nowIsoSchema.optional(),
        sourceId: z.string().min(1).optional(),
        kind: z
          .enum(['invoice', 'payment_run', 'cash_forecast', 'close_questions', 'delivery_note', 'statement', 'portal', 'other'])
          .optional(),
        invoiceNumber: z.string().min(1).optional(),
        query: z.string().optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async (args) => textResult(reader.documentsRead(args)),
  );

  return server;
}

function sourceItem(caller: SourcesCaller, publicUrl: string, collection: SourceCollection, sourceId: string, at: string): unknown {
  const reader = createSourceReader(bundle, caller, publicUrl);
  switch (collection) {
    case 'mail':
      return reader.mailSearch({ nowIso: at, sourceId }).items[0] ?? null;
    case 'bank':
      return reader.bankTransactions({ nowIso: at, sourceId }).items[0] ?? null;
    case 'calendar':
      return reader.calendarList({ nowIso: at }).items.find((item) => item.sourceId === sourceId) ?? null;
    case 'documents':
      return reader.documentsRead({ nowIso: at, sourceId }).items[0] ?? null;
  }
}

export async function handleSourcesRequest(
  request: Request,
  env: SourcesEnv,
  nowMs = Date.now(),
): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/healthz') {
    return jsonResponse({ ok: true, service: 'ambient-step-02-sources', readOnly: true });
  }

  const secret = env.SOURCES_AUTH_SECRET ?? '';
  const publicUrl = env.SOURCES_PUBLIC_URL ?? DEFAULT_PUBLIC_URL;
  const caller = await callerFromAuthorization(request.headers.get('authorization'), secret, nowMs);
  if (!caller) {
    return jsonResponse({ error: 'unauthorized', message: 'A valid signed bearer token is required; the tenant comes from identity only.' }, 401);
  }
  if (!fixtureForCaller(bundle, caller)) {
    return jsonResponse({ error: 'unknown_tenant' }, 403);
  }

  if (url.pathname === '/mcp') {
    const server = buildServer(caller, publicUrl);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(request);
    } finally {
      await server.close().catch(() => undefined);
    }
  }

  const sourceMatch = /^\/source\/([^/]+)\/(mail|bank|calendar|documents)\/([^/]+)$/.exec(url.pathname);
  if (request.method === 'GET' && sourceMatch) {
    const [, encodedOrg, collection, encodedSourceId] = sourceMatch;
    const org = decodeURIComponent(encodedOrg ?? '');
    if (org !== caller.orgId) return jsonResponse({ error: 'not_found' }, 404);
    const fixture = fixtureForCaller(bundle, caller);
    const at = url.searchParams.get('at') ?? fixture?.startedAt ?? '';
    const item = sourceItem(caller, publicUrl, collection as SourceCollection, decodeURIComponent(encodedSourceId ?? ''), at);
    if (!item) return jsonResponse({ error: 'not_found' }, 404);
    return jsonResponse({ item });
  }

  return jsonResponse({ error: 'not_found' }, 404);
}

export default {
  fetch(request: Request, env: SourcesEnv): Promise<Response> {
    return handleSourcesRequest(request, env);
  },
};
