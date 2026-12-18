import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import type { DbExplorerService } from './db-explorer.js';
import type { DevDockEventBus } from './events.js';
import type { LogService } from './logs.js';
import { handleHttpMcpRequest, type McpDeps } from './mcp.js';
import type { DevDockStorage } from './storage.js';
import type { LogLevel } from './types.js';
import type { WebhookService } from './webhooks.js';

export interface DevDockAppDeps {
  storage: DevDockStorage;
  events: DevDockEventBus;
  webhooks: WebhookService;
  logs: LogService;
  dbExplorer: DbExplorerService;
  httpPort: number;
  smtpPort: number;
  workspaceDir: string;
  defaultReplayTarget?: string;
  uiDistDir?: string;
  onSeedDemo?: () => Promise<{ seeded: boolean; details: Record<string, number> }>;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function resolveUiDistDir(explicitDir?: string): string {
  if (explicitDir) return explicitDir;
  // Compiled server lives in dist/server/app.js -> dist/ui
  const fromDist = path.resolve(import.meta.dirname, '../ui');
  if (fs.existsSync(fromDist)) return fromDist;
  // Dev mode via tsx lives in src/server/app.ts -> dist/ui
  return path.resolve(import.meta.dirname, '../../dist/ui');
}

export function createDevDockApp(deps: DevDockAppDeps): Hono {
  const app = new Hono();
  const uiDir = resolveUiDistDir(deps.uiDistDir);

  app.use('/api/*', cors());
  app.use('/hooks/*', cors());
  app.use('/mcp', cors());

  app.get('/api/health', (c) => {
    return c.json({ ok: true, service: 'devdock', version: '0.1.0' });
  });

  app.get('/api/config', (c) => {
    return c.json({
      httpPort: deps.httpPort,
      smtpPort: deps.smtpPort,
      workspaceDir: deps.workspaceDir,
      defaultReplayTarget: deps.defaultReplayTarget ?? 'http://localhost:3000/api/webhooks',
    });
  });

  app.get('/api/stats', (c) => {
    const counts = deps.storage.getCounts();
    const databases = deps.dbExplorer.discoverDatabases().length;
    return c.json({ ...counts, databases });
  });

  // Real-time SSE stream
  app.get('/api/events', (c) => {
    return streamSSE(c, async (stream) => {
      let closed = false;
      const unsubscribe = deps.events.subscribe((event) => {
        if (closed) return;
        void stream.writeSSE({
          event: event.type,
          data: JSON.stringify(event.payload),
        });
      });

      const heartbeat = setInterval(() => {
        if (closed) return;
        void stream.writeSSE({ event: 'ping', data: '{}' });
      }, 20_000);

      stream.onAbort(() => {
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
      });

      await stream.writeSSE({
        event: 'connected',
        data: JSON.stringify({ timestamp: new Date().toISOString() }),
      });

      while (!closed) {
        await stream.sleep(1000);
      }
    });
  });

  // Emails API
  app.get('/api/emails', (c) => {
    const search = c.req.query('search');
    const limit = Number(c.req.query('limit') ?? 100);
    return c.json({ emails: deps.storage.listEmails({ search, limit }) });
  });

  app.get('/api/emails/:id', (c) => {
    const email = deps.storage.getEmail(c.req.param('id'));
    if (!email) return c.json({ error: 'Email not found' }, 404);
    return c.json({ email });
  });

  app.get('/api/emails/:id/attachments/:attId', (c) => {
    const att = deps.storage.getEmailAttachment(c.req.param('id'), c.req.param('attId'));
    if (!att) return c.json({ error: 'Attachment not found' }, 404);
    const bytes = Buffer.from(att.contentBase64, 'base64');
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': att.contentType,
        'Content-Disposition': `attachment; filename="${att.filename.replace(/"/g, '')}"`,
        'Content-Length': String(bytes.length),
      },
    });
  });

  app.delete('/api/emails', (c) => {
    deps.storage.clearEmails();
    deps.events.emit({ type: 'email:clear', payload: {} });
    return c.json({ ok: true });
  });

  // Webhook Catcher endpoints (/hooks/:channel and /hooks/:channel/*)
  const handleHookCapture = async (c: {
    req: {
      param: (name: string) => string;
      method: string;
      path: string;
      query: () => Record<string, string>;
      header: () => Record<string, string>;
      text: () => Promise<string>;
      raw: Request;
    };
    json: (data: unknown, status?: number) => Response;
  }) => {
    const channel = c.req.param('channel') || 'default';
    const body = await c.req.text();
    const headers = c.req.header();
    const query = c.req.query();
    const sourceIp =
      headers['x-forwarded-for']?.split(',')[0]?.trim() ||
      headers['x-real-ip'] ||
      '127.0.0.1';

    const record = deps.webhooks.capture({
      channel,
      method: c.req.method,
      path: c.req.path,
      query,
      headers,
      body,
      sourceIp,
    });

    const channelConfig = deps.webhooks.getChannelConfig(channel);
    if (channelConfig.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, channelConfig.delayMs));
    }

    const queryStatus = Number(query._status ?? headers['x-devdock-status']);
    const responseStatus =
      Number.isInteger(queryStatus) && queryStatus >= 100 && queryStatus < 600
        ? queryStatus
        : channelConfig.responseStatus;

    if (channelConfig.responseBody !== null && channelConfig.responseBody !== '') {
      const contentType = channelConfig.responseBody.trim().startsWith('{')
        ? 'application/json; charset=utf-8'
        : 'text/plain; charset=utf-8';
      return new Response(channelConfig.responseBody, {
        status: responseStatus,
        headers: { 'Content-Type': contentType },
      });
    }

    return c.json(
      {
        received: true,
        id: record.id,
        channel: record.channel,
        signature: record.signature,
        capturedAt: record.createdAt,
      },
      responseStatus,
    );
  };

  app.all('/hooks/:channel', handleHookCapture as never);
  app.all('/hooks/:channel/*', handleHookCapture as never);

  // Webhooks API
  app.get('/api/webhooks', (c) => {
    const channel = c.req.query('channel') || undefined;
    const method = c.req.query('method') || undefined;
    const search = c.req.query('search') || undefined;
    const limit = Number(c.req.query('limit') ?? 100);
    return c.json({ webhooks: deps.storage.listWebhooks({ channel, method, search, limit }) });
  });

  app.get('/api/webhooks/channels', (c) => {
    return c.json({ channels: deps.storage.listWebhookChannelConfigs() });
  });

  app.get('/api/webhooks/channels/:channel', (c) => {
    return c.json({ config: deps.webhooks.getChannelConfig(c.req.param('channel')) });
  });

  app.put('/api/webhooks/channels/:channel', async (c) => {
    const channel = c.req.param('channel');
    const body = (await c.req.json()) as {
      secret?: string | null;
      responseStatus?: number;
      responseBody?: string | null;
      delayMs?: number;
    };
    const config = deps.webhooks.setChannelConfig(channel, body);
    return c.json({ config });
  });

  app.get('/api/webhooks/:id', (c) => {
    const webhook = deps.storage.getWebhook(c.req.param('id'));
    if (!webhook) return c.json({ error: 'Webhook not found' }, 404);
    return c.json({ webhook });
  });

  app.post('/api/webhooks/:id/replay', async (c) => {
    const id = c.req.param('id');
    let body: { targetUrl?: string; headers?: Record<string, string> } = {};
    try {
      body = (await c.req.json()) as { targetUrl?: string; headers?: Record<string, string> };
    } catch {
      body = {};
    }

    const targetUrl = body.targetUrl?.trim() || deps.defaultReplayTarget;
    if (!targetUrl) {
      return c.json({ error: 'targetUrl is required' }, 400);
    }

    try {
      const replay = await deps.webhooks.replay(id, targetUrl, body.headers);
      return c.json({ replay });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ error: message }, message.includes('not found') ? 404 : 400);
    }
  });

  app.delete('/api/webhooks', (c) => {
    deps.storage.clearWebhooks();
    deps.events.emit({ type: 'webhook:clear', payload: {} });
    return c.json({ ok: true });
  });

  // Logs API
  app.get('/api/logs', (c) => {
    const level = (c.req.query('level') || 'all') as LogLevel | 'all';
    const source = c.req.query('source') || undefined;
    const search = c.req.query('search') || undefined;
    const limit = Number(c.req.query('limit') ?? 250);
    return c.json({ logs: deps.storage.listLogs({ level, source, search, limit }) });
  });

  app.post('/api/logs', async (c) => {
    const contentType = c.req.header('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const payload = (await c.req.json()) as
        | {
            message?: string;
            line?: string;
            level?: LogLevel;
            source?: string;
            fields?: Record<string, unknown>;
            timestamp?: string;
          }
        | Array<{
            message?: string;
            line?: string;
            level?: LogLevel;
            source?: string;
            fields?: Record<string, unknown>;
            timestamp?: string;
          }>;

      const items = Array.isArray(payload) ? payload : [payload];
      const inserted = items
        .map((item) => {
          if (item.line) {
            return deps.logs.ingestLine(item.line, {
              source: item.source,
              defaultLevel: item.level,
            });
          }
          if (item.message) {
            return deps.logs.ingestStructured({
              message: item.message,
              level: item.level,
              source: item.source,
              fields: item.fields ?? null,
              timestamp: item.timestamp,
            });
          }
          return null;
        })
        .filter(Boolean);

      return c.json({ ok: true, count: inserted.length, logs: inserted }, 201);
    }

    const rawText = await c.req.text();
    const source = c.req.query('source') || 'http';
    const lines = rawText.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const inserted = lines.map((line) => deps.logs.ingestLine(line, { source })).filter(Boolean);
    return c.json({ ok: true, count: inserted.length, logs: inserted }, 201);
  });

  app.delete('/api/logs', (c) => {
    deps.storage.clearLogs();
    deps.events.emit({ type: 'log:clear', payload: {} });
    return c.json({ ok: true });
  });

  // DB Explorer API
  app.get('/api/db/files', (c) => {
    return c.json({ files: deps.dbExplorer.discoverDatabases() });
  });

  app.get('/api/db/schema', async (c) => {
    const dbPath = c.req.query('path');
    if (!dbPath) return c.json({ error: 'path query parameter is required' }, 400);
    try {
      const tables = await deps.dbExplorer.getSchema(dbPath);
      return c.json({ path: dbPath, tables });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.get('/api/db/rows', async (c) => {
    const dbPath = c.req.query('path');
    const table = c.req.query('table');
    const limit = Number(c.req.query('limit') ?? 50);
    const offset = Number(c.req.query('offset') ?? 0);
    if (!dbPath || !table) {
      return c.json({ error: 'path and table query parameters are required' }, 400);
    }
    try {
      const result = await deps.dbExplorer.getTableRows(dbPath, table, limit, offset);
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post('/api/db/query', async (c) => {
    const body = (await c.req.json()) as { path?: string; sql?: string; limit?: number };
    if (!body.path || !body.sql) {
      return c.json({ error: 'path and sql are required' }, 400);
    }
    try {
      const result = await deps.dbExplorer.runReadOnlyQuery(body.path, body.sql, body.limit ?? 200);
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // Demo & clear-all endpoints
  app.post('/api/demo/seed', async (c) => {
    if (!deps.onSeedDemo) {
      return c.json({ error: 'Demo seeder is not configured' }, 501);
    }
    const result = await deps.onSeedDemo();
    return c.json(result);
  });

  app.delete('/api/clear-all', (c) => {
    deps.storage.clearEmails();
    deps.storage.clearWebhooks();
    deps.storage.clearLogs();
    deps.events.emit({ type: 'email:clear', payload: {} });
    deps.events.emit({ type: 'webhook:clear', payload: {} });
    deps.events.emit({ type: 'log:clear', payload: {} });
    return c.json({ ok: true });
  });

  // Built-in MCP Streamable HTTP endpoint
  const mcpDeps: McpDeps = {
    storage: deps.storage,
    webhooks: deps.webhooks,
    dbExplorer: deps.dbExplorer,
    httpPort: deps.httpPort,
    smtpPort: deps.smtpPort,
    workspaceDir: deps.workspaceDir,
  };
  app.all('/mcp', async (c) => {
    return handleHttpMcpRequest(c.req.raw, mcpDeps);
  });

  // Serve built React UI (with SPA fallback)
  app.get('*', (c) => {
    if (!fs.existsSync(uiDir)) {
      return c.text('DevDock UI is not built yet. Run "npm run build:ui".', 404);
    }

    const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
    const normalized = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
    const candidate = path.resolve(uiDir, `.${normalized}`);

    if (candidate.startsWith(uiDir) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      const ext = path.extname(candidate).toLowerCase();
      const mime = MIME_TYPES[ext] ?? 'application/octet-stream';
      const content = fs.readFileSync(candidate);
      return new Response(content, {
        status: 200,
        headers: { 'Content-Type': mime },
      });
    }

    const indexPath = path.join(uiDir, 'index.html');
    if (fs.existsSync(indexPath)) {
      return new Response(fs.readFileSync(indexPath), {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    return c.text('Not Found', 404);
  });

  return app;
}
