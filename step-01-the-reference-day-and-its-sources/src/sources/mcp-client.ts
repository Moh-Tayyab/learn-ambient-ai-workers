import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { z } from 'zod';
import { AskSnapshotSchema, type AskSnapshot } from '../contracts/ask.ts';
import {
  BankTransactionsResponseSchema,
  CalendarListResponseSchema,
  DocumentsReadResponseSchema,
  MailSearchResponseSchema,
  SOURCE_COLLECTION_KINDS,
  type BankTransactionsResponse,
  type CalendarListResponse,
  type DocumentsReadResponse,
  type MailSearchResponse,
  type SourcesToolName,
} from '../contracts/sources.ts';

export interface SourcesMcpClientOptions {
  /** Base URL of the sandbox sources Worker, for example https://ambient-step-01-sources....workers.dev */
  url: string;
  /** Signed caller token whose orgId came from verified identity, never from tool arguments. */
  token: string;
  /** Test seam; production uses the runtime fetch inside the MCP transport. */
  fetchImpl?: typeof fetch;
}

export const SOURCES_MCP_TOOLS: SourcesToolName[] = [
  'mail_search',
  'bank_transactions',
  'calendar_list',
  'documents_read',
];

/**
 * MCP client for the sandbox sources Worker. Every source read goes through the four
 * read-only MCP tools; the worker never imports fixture files or the sources bundle.
 */
export class SourcesMcpClient {
  private readonly url: string;
  private readonly token: string;
  private readonly fetchImpl?: typeof fetch;
  private clientPromise: Promise<Client> | null = null;

  constructor(options: SourcesMcpClientOptions) {
    this.url = options.url.replace(/\/+$/, '');
    this.token = options.token;
    this.fetchImpl = options.fetchImpl;
  }

  private async client(): Promise<Client> {
    if (!this.clientPromise) {
      this.clientPromise = (async () => {
        const transport = new StreamableHTTPClientTransport(new URL(`${this.url}/mcp`), {
          requestInit: {
            headers: {
              authorization: `Bearer ${this.token}`,
            },
          },
          ...(this.fetchImpl ? { fetch: this.fetchImpl as never } : {}),
        });
        const client = new Client({ name: 'ambient-step-01-worker', version: '1.0.0' });
        await client.connect(transport);
        return client;
      })();
    }
    return this.clientPromise;
  }

  private async callTool<T>(name: SourcesToolName, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
    const client = await this.client();
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) {
      const detail = Array.isArray(result.content)
        ? result.content
            .filter((c): c is { type: 'text'; text: string } => !!c && typeof c === 'object' && 'type' in c && c.type === 'text')
            .map((c) => c.text)
            .join(' ')
        : '';
      throw new Error(`Sources MCP tool ${name} failed: ${detail || 'tool error'}`);
    }
    const content = Array.isArray(result.content) ? result.content : [];
    const textBlock = content.find(
      (c): c is { type: 'text'; text: string } => !!c && typeof c === 'object' && 'type' in c && c.type === 'text',
    );
    if (!textBlock) throw new Error(`Sources MCP tool ${name} returned no text content.`);
    return schema.parse(JSON.parse(textBlock.text));
  }

  async listTools(): Promise<string[]> {
    const client = await this.client();
    const listed = await client.listTools();
    return listed.tools.map((tool) => tool.name);
  }

  async mailSearch(args: { nowIso?: string; sourceId?: string; since?: string; query?: string; limit?: number } = {}): Promise<MailSearchResponse> {
    return this.callTool('mail_search', args, MailSearchResponseSchema);
  }

  async bankTransactions(args: { nowIso?: string; sourceId?: string; since?: string } = {}): Promise<BankTransactionsResponse> {
    return this.callTool('bank_transactions', args, BankTransactionsResponseSchema);
  }

  async calendarList(args: { nowIso?: string } = {}): Promise<CalendarListResponse> {
    return this.callTool('calendar_list', args, CalendarListResponseSchema);
  }

  async documentsRead(args: {
    nowIso?: string;
    sourceId?: string;
    kind?: string;
    invoiceNumber?: string;
    query?: string;
  } = {}): Promise<DocumentsReadResponse> {
    return this.callTool('documents_read', args, DocumentsReadResponseSchema);
  }

  /** Fetches the four read-only collections at one simulated instant. */
  async fetchSnapshot(nowIso: string): Promise<AskSnapshot> {
    const [mail, bank, calendar, documents] = await Promise.all([
      this.mailSearch({ nowIso }),
      this.bankTransactions({ nowIso }),
      this.calendarList({ nowIso }),
      this.documentsRead({ nowIso }),
    ]);
    return AskSnapshotSchema.parse({
      nowIso,
      mail: mail.items,
      bank: bank.items,
      latestBalanceMinor: bank.latestBalanceMinor,
      calendar: calendar.items,
      withheldPrivateCount: calendar.withheldPrivateCount,
      documents: documents.items,
    });
  }

  async close(): Promise<void> {
    if (!this.clientPromise) return;
    const pending = this.clientPromise;
    this.clientPromise = null;
    try {
      const client = await pending;
      await client.close().catch(() => undefined);
    } catch {
      // Connection never completed; nothing to close.
    }
  }

  /** The four tool names this client is allowed to call, mapped to their source collection. */
  toolNameFor(kind: 'mail' | 'bank' | 'calendar' | 'document'): SourcesToolName {
    const entry = (Object.entries(SOURCE_COLLECTION_KINDS) as Array<[SourcesToolName, string]>).find(([, value]) => value === kind);
    if (!entry) throw new Error(`Unknown source kind: ${kind}`);
    return entry[0];
  }
}
