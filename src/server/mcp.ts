import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import type { DbExplorerService } from './db-explorer.js';
import type { DevDockStorage } from './storage.js';
import type { WebhookService } from './webhooks.js';

export interface McpDeps {
  storage: DevDockStorage;
  webhooks: WebhookService;
  dbExplorer: DbExplorerService;
  httpPort: number;
  smtpPort: number;
  workspaceDir: string;
}

function jsonToolResult(data: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorToolResult(message: string) {
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: `Error: ${message}`,
      },
    ],
  };
}

export function createDevDockMcpServer(deps: McpDeps): McpServer {
  const server = new McpServer({
    name: 'devdock',
    version: '0.1.0',
  });

  server.registerTool(
    'devdock_status',
    {
      description:
        'Get DevDock overview: counts of caught emails, webhooks, server logs, and auto-discovered local SQLite databases.',
    },
    async () => {
      const counts = deps.storage.getCounts();
      const databases = deps.dbExplorer.discoverDatabases();
      return jsonToolResult({
        workspaceDir: deps.workspaceDir,
        httpPort: deps.httpPort,
        smtpPort: deps.smtpPort,
        counts,
        databases: databases.map((d) => ({
          relativePath: d.relativePath,
          sizeBytes: d.sizeBytes,
          modifiedAt: d.modifiedAt,
        })),
      });
    },
  );

  server.registerTool(
    'list_emails',
    {
      description:
        'List caught transactional emails from the local SMTP server, including extracted OTP codes and magic links.',
      inputSchema: {
        search: z.string().optional().describe('Optional search term matching subject, sender, recipient, or body'),
        limit: z.number().int().min(1).max(100).optional().describe('Maximum number of emails to return (default 20)'),
      },
    },
    async ({ search, limit }) => {
      const emails = deps.storage.listEmails({ search, limit: limit ?? 20 });
      return jsonToolResult(
        emails.map((e) => ({
          id: e.id,
          from: e.from,
          to: e.to,
          subject: e.subject,
          extracted: e.extracted,
          attachmentCount: e.attachments.length,
          createdAt: e.createdAt,
        })),
      );
    },
  );

  server.registerTool(
    'get_email',
    {
      description: 'Get full details of a caught email by ID (headers, text, HTML, attachments, and extracted OTPs/links).',
      inputSchema: {
        id: z.string().describe('Email ID from list_emails'),
      },
    },
    async ({ id }) => {
      const email = deps.storage.getEmail(id);
      if (!email) return errorToolResult(`Email not found: ${id}`);
      const { raw: _raw, ...rest } = email;
      return jsonToolResult(rest);
    },
  );

  server.registerTool(
    'list_webhooks',
    {
      description: 'List captured incoming webhooks across all or a specific channel.',
      inputSchema: {
        channel: z.string().optional().describe('Filter by webhook channel name (e.g. stripe, github, clerk)'),
        method: z.string().optional().describe('Filter by HTTP method (e.g. POST, GET)'),
        search: z.string().optional().describe('Optional search term across headers, path, or body'),
        limit: z.number().int().min(1).max(100).optional().describe('Maximum number of webhooks to return (default 20)'),
      },
    },
    async ({ channel, method, search, limit }) => {
      const hooks = deps.storage.listWebhooks({ channel, method, search, limit: limit ?? 20 });
      return jsonToolResult(
        hooks.map((w) => ({
          id: w.id,
          channel: w.channel,
          method: w.method,
          path: w.path,
          contentType: w.contentType,
          signature: w.signature,
          replayCount: w.replays.length,
          lastReplayStatus: w.replays[0]?.status ?? null,
          createdAt: w.createdAt,
          preview: w.body.slice(0, 300),
        })),
      );
    },
  );

  server.registerTool(
    'get_webhook',
    {
      description: 'Get full headers, query parameters, body, and replay history for a captured webhook.',
      inputSchema: {
        id: z.string().describe('Webhook ID from list_webhooks'),
      },
    },
    async ({ id }) => {
      const hook = deps.storage.getWebhook(id);
      if (!hook) return errorToolResult(`Webhook not found: ${id}`);
      return jsonToolResult(hook);
    },
  );

  server.registerTool(
    'replay_webhook',
    {
      description: 'Replay a previously captured webhook to a local or remote HTTP endpoint and inspect response status, timing, and body.',
      inputSchema: {
        id: z.string().describe('Webhook ID to replay'),
        targetUrl: z.string().url().describe('Target URL to send the replayed webhook to (e.g. http://localhost:3000/api/webhooks/stripe)'),
      },
    },
    async ({ id, targetUrl }) => {
      try {
        const replay = await deps.webhooks.replay(id, targetUrl);
        return jsonToolResult(replay);
      } catch (err) {
        return errorToolResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'query_logs',
    {
      description: 'Search and filter captured server logs (from devdock run or HTTP log ingestion).',
      inputSchema: {
        level: z.enum(['all', 'error', 'warn', 'info', 'debug']).optional().describe('Filter by severity level (default all)'),
        source: z.string().optional().describe('Filter by log source name'),
        search: z.string().optional().describe('Search substring in message or raw log payload'),
        limit: z.number().int().min(1).max(500).optional().describe('Maximum log entries to return (default 50)'),
      },
    },
    async ({ level, source, search, limit }) => {
      const logs = deps.storage.listLogs({
        level: level ?? 'all',
        source,
        search,
        limit: limit ?? 50,
      });
      return jsonToolResult(logs);
    },
  );

  server.registerTool(
    'list_databases',
    {
      description:
        'List auto-discovered local SQLite (.db / .sqlite / .sqlite3) files and configured Postgres connections.',
    },
    async () => {
      return jsonToolResult(deps.dbExplorer.discoverDatabases());
    },
  );

  server.registerTool(
    'describe_database',
    {
      description: 'Inspect tables, row counts, and column schemas of a local SQLite or Postgres database.',
      inputSchema: {
        dbPath: z.string().describe('Relative path to a SQLite file or Postgres URL from list_databases'),
      },
    },
    async ({ dbPath }) => {
      try {
        const tables = await deps.dbExplorer.getSchema(dbPath);
        return jsonToolResult({ dbPath, tables });
      } catch (err) {
        return errorToolResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'query_database',
    {
      description: 'Run a strictly read-only SQL query (SELECT / WITH / EXPLAIN) against a local SQLite or Postgres database.',
      inputSchema: {
        dbPath: z.string().describe('Relative path to a SQLite file or Postgres URL from list_databases'),
        sql: z.string().describe('Read-only SQL query to execute'),
        limit: z.number().int().min(1).max(500).optional().describe('Max rows to return (default 100)'),
      },
    },
    async ({ dbPath, sql, limit }) => {
      try {
        const result = await deps.dbExplorer.runReadOnlyQuery(dbPath, sql, limit ?? 100);
        return jsonToolResult(result);
      } catch (err) {
        return errorToolResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  return server;
}

export async function startStdioMcpServer(deps: McpDeps): Promise<void> {
  const server = createDevDockMcpServer(deps);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

export async function handleHttpMcpRequest(req: Request, deps: McpDeps): Promise<Response> {
  const server = createDevDockMcpServer(deps);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    await transport.close();
    await server.close();
  }
}
