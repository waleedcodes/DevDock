import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { runDevDockInit } from '../cli/init.js';
import { validateReadOnlySql } from '../server/db-explorer.js';
import { startDevDock, type DevDockRuntime } from '../server/runtime.js';

async function sendRawSmtpEmail(port: number, opts: {
  from: string;
  to: string;
  data: string;
}): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const steps = [
      `EHLO localhost\r\n`,
      `MAIL FROM:<${opts.from}>\r\n`,
      `RCPT TO:<${opts.to}>\r\n`,
      `DATA\r\n`,
      `${opts.data}\r\n.\r\n`,
      `QUIT\r\n`,
    ];
    let stepIndex = 0;
    let buffer = '';

    socket.on('error', reject);
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (!buffer.endsWith('\n')) return;
      const lines = buffer.trim().split('\r\n');
      const lastLine = lines[lines.length - 1] ?? '';
      // Wait for final multiline SMTP response (3 digits + space)
      if (!/^\d{3}\s/.test(lastLine)) return;
      buffer = '';

      const code = Number(lastLine.slice(0, 3));
      if (code >= 400) {
        socket.destroy();
        reject(new Error(`SMTP error: ${lastLine}`));
        return;
      }

      if (stepIndex < steps.length) {
        socket.write(steps[stepIndex]);
        stepIndex += 1;
      } else {
        socket.end();
        resolve();
      }
    });
  });
}

describe('DevDock integration suite', () => {
  let tmpDir: string;
  let runtime: DevDockRuntime;
  let baseUrl: string;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devdock-test-'));

    // Create a user SQLite database in the workspace for DB Explorer tests
    const userDbPath = path.join(tmpDir, 'app.db');
    const userDb = new DatabaseSync(userDbPath);
    userDb.exec(`
      CREATE TABLE accounts (id INTEGER PRIMARY KEY, email TEXT NOT NULL, role TEXT NOT NULL);
      INSERT INTO accounts (email, role) VALUES ('alice@example.com', 'admin'), ('bob@example.com', 'member');
    `);
    userDb.close();

    runtime = await startDevDock({
      httpPort: 0,
      smtpPort: 0,
      host: '127.0.0.1',
      workspaceDir: tmpDir,
      dataDir: path.join(tmpDir, '.devdock'),
      inMemory: false,
    });

    baseUrl = `http://127.0.0.1:${runtime.httpPort}`;
  });

  after(async () => {
    await runtime.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves health and config endpoints', async () => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { ok: boolean; service: string };
    assert.equal(health.ok, true);
    assert.equal(health.service, 'devdock');
  });

  it('captures SMTP emails and extracts OTPs and magic links', async () => {
    const mime = [
      'From: Auth <auth@example.com>',
      'To: alice@example.com',
      'Subject: Verify your account',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Your verification code is 739104.',
      'Or open: http://localhost:3000/auth/magic?token=abc123',
    ].join('\r\n');

    await sendRawSmtpEmail(runtime.smtpPort, {
      from: 'auth@example.com',
      to: 'alice@example.com',
      data: mime,
    });

    const res = await fetch(`${baseUrl}/api/emails`);
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      emails: Array<{
        subject: string;
        extracted: { otps: string[]; links: string[] };
      }>;
    };

    assert.equal(data.emails.length, 1);
    assert.equal(data.emails[0].subject, 'Verify your account');
    assert.ok(data.emails[0].extracted.otps.includes('739104'));
    assert.ok(data.emails[0].extracted.links.includes('http://localhost:3000/auth/magic?token=abc123'));
  });

  it('captures incoming webhooks and supports 1-click replay', async () => {
    const hookRes = await fetch(`${baseUrl}/hooks/stripe?env=local`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': 't=123,v1=abc',
      },
      body: JSON.stringify({ id: 'evt_1', type: 'invoice.paid' }),
    });
    assert.equal(hookRes.status, 200);
    const hookBody = (await hookRes.json()) as { received: boolean; id: string; channel: string };
    assert.equal(hookBody.received, true);
    assert.equal(hookBody.channel, 'stripe');

    // Spin up a local target endpoint to receive the replayed webhook
    let receivedHeader = '';
    let receivedPayload = '';
    const receiver = http.createServer((req, res) => {
      receivedHeader = String(req.headers['x-devdock-replayed'] ?? '');
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        receivedPayload = Buffer.concat(chunks).toString('utf8');
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ processed: true }));
      });
    });

    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    const addr = receiver.address();
    const targetPort = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const replayRes = await fetch(`${baseUrl}/api/webhooks/${hookBody.id}/replay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetUrl: `http://127.0.0.1:${targetPort}/api/stripe` }),
      });
      assert.equal(replayRes.status, 200);
      const replayJson = (await replayRes.json()) as {
        replay: { status: number; responseBody: string };
      };
      assert.equal(replayJson.replay.status, 202);
      assert.match(replayJson.replay.responseBody, /processed/);
      assert.equal(receivedHeader, 'true');
      assert.match(receivedPayload, /invoice\.paid/);
    } finally {
      await new Promise<void>((resolve) => receiver.close(() => resolve()));
    }
  });

  it('ingests structured JSON and plain text logs with level filtering', async () => {
    const pinoLine = JSON.stringify({
      level: 50,
      msg: 'Database connection refused',
      code: 'ECONNREFUSED',
    });

    const postRes = await fetch(`${baseUrl}/api/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([
        { line: pinoLine, source: 'api' },
        { message: 'Server started on :3000', level: 'info', source: 'api' },
      ]),
    });
    assert.equal(postRes.status, 201);

    const errRes = await fetch(`${baseUrl}/api/logs?level=error`);
    assert.equal(errRes.status, 200);
    const errData = (await errRes.json()) as {
      logs: Array<{ level: string; message: string; fields: { code?: string } | null }>;
    };
    assert.equal(errData.logs.length, 1);
    assert.equal(errData.logs[0].message, 'Database connection refused');
    assert.equal(errData.logs[0].fields?.code, 'ECONNREFUSED');
  });

  it('discovers local SQLite files and enforces read-only queries', async () => {
    const filesRes = await fetch(`${baseUrl}/api/db/files`);
    assert.equal(filesRes.status, 200);
    const filesData = (await filesRes.json()) as { files: Array<{ relativePath: string }> };
    assert.ok(filesData.files.some((f) => f.relativePath === 'app.db'));
    assert.ok(!filesData.files.some((f) => f.relativePath.includes('devdock.db')));

    const schemaRes = await fetch(`${baseUrl}/api/db/schema?path=app.db`);
    assert.equal(schemaRes.status, 200);
    const schemaData = (await schemaRes.json()) as {
      tables: Array<{ name: string; rowCount: number }>;
    };
    assert.equal(schemaData.tables[0].name, 'accounts');
    assert.equal(schemaData.tables[0].rowCount, 2);

    const selectRes = await fetch(`${baseUrl}/api/db/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'app.db', sql: 'SELECT email, role FROM accounts ORDER BY id' }),
    });
    assert.equal(selectRes.status, 200);
    const selectData = (await selectRes.json()) as {
      rowCount: number;
      rows: Array<{ email: string }>;
    };
    assert.equal(selectData.rowCount, 2);
    assert.equal(selectData.rows[0].email, 'alice@example.com');

    // Mutating SQL must be blocked
    const dropRes = await fetch(`${baseUrl}/api/db/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'app.db', sql: 'DROP TABLE accounts' }),
    });
    assert.equal(dropRes.status, 400);

    // Path traversal must be blocked
    const traversalRes = await fetch(`${baseUrl}/api/db/schema?path=../etc/passwd`);
    assert.equal(traversalRes.status, 400);
  });

  it('serves MCP Streamable HTTP tools at /mcp', async () => {
    const mcpHeaders = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };

    const listRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
      }),
    });
    assert.equal(listRes.status, 200);
    const listData = (await listRes.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    const toolNames = listData.result.tools.map((t) => t.name);
    assert.ok(toolNames.includes('devdock_status'));
    assert.ok(toolNames.includes('list_emails'));
    assert.ok(toolNames.includes('replay_webhook'));
    assert.ok(toolNames.includes('query_database'));

    const callRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'devdock_status', arguments: {} },
      }),
    });
    assert.equal(callRes.status, 200);
    const callData = (await callRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const parsed = JSON.parse(callData.result.content[0].text) as {
      counts: { emails: number; webhooks: number; logs: number };
    };
    assert.ok(parsed.counts.emails >= 1);
    assert.ok(parsed.counts.webhooks >= 1);
    assert.ok(parsed.counts.logs >= 1);
  });

  it('seeds demo data cleanly via POST /api/demo/seed', async () => {
    const seedRes = await fetch(`${baseUrl}/api/demo/seed`, { method: 'POST' });
    assert.equal(seedRes.status, 200);
    const seedData = (await seedRes.json()) as { seeded: boolean };
    assert.equal(seedData.seeded, true);
  });

  it('verifies webhook HMAC signatures and applies custom channel mock responses', async () => {
    const secret = 'whsec_test_secret';
    const ruleRes = await fetch(`${baseUrl}/api/webhooks/channels/payments`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret,
        responseStatus: 429,
        responseBody: JSON.stringify({ error: 'rate_limited' }),
        delayMs: 0,
      }),
    });
    assert.equal(ruleRes.status, 200);

    const payload = JSON.stringify({ id: 'evt_sig_1', type: 'payment_intent.succeeded' });
    const ts = '1766070000';
    const sig = createHmac('sha256', secret).update(`${ts}.${payload}`).digest('hex');

    const validRes = await fetch(`${baseUrl}/hooks/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': `t=${ts},v1=${sig}`,
      },
      body: payload,
    });
    assert.equal(validRes.status, 429);
    const validBody = (await validRes.json()) as { error: string };
    assert.equal(validBody.error, 'rate_limited');

    const badRes = await fetch(`${baseUrl}/hooks/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': `t=${ts},v1=deadbeef`,
      },
      body: payload,
    });
    assert.equal(badRes.status, 429);

    const listRes = await fetch(`${baseUrl}/api/webhooks?channel=payments`);
    const listData = (await listRes.json()) as {
      webhooks: Array<{ signature: { provider: string; verified: boolean } }>;
    };
    assert.equal(listData.webhooks.length, 2);
    assert.equal(listData.webhooks[0].signature.provider, 'stripe');
    assert.equal(listData.webhooks[0].signature.verified, false);
    assert.equal(listData.webhooks[1].signature.verified, true);
  });

  it('discovers Postgres URLs from .env with credential masking and validates Postgres read-only SQL', async () => {
    fs.writeFileSync(
      path.join(tmpDir, '.env'),
      'DATABASE_URL="postgres://admin:supersecret@localhost:5432/myapp"\n',
      'utf8',
    );
    const filesRes = await fetch(`${baseUrl}/api/db/files`);
    const filesData = (await filesRes.json()) as {
      files: Array<{ engine: string; relativePath: string }>;
    };
    const pgEntry = filesData.files.find((f) => f.engine === 'postgres');
    assert.ok(pgEntry);
    assert.equal(pgEntry.relativePath, 'postgres://localhost:5432/myapp');
    assert.ok(!pgEntry.relativePath.includes('supersecret'));

    assert.equal(
      validateReadOnlySql('SELECT id, email FROM users LIMIT 10;', 'postgres'),
      'SELECT id, email FROM users LIMIT 10',
    );
    assert.throws(() => validateReadOnlySql('DELETE FROM users', 'postgres'));
  });

  it('initializes MCP configs and .gitignore without clobbering existing servers', () => {
    const initDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devdock-init-'));
    try {
      fs.mkdirSync(path.join(initDir, '.cursor'), { recursive: true });
      fs.writeFileSync(
        path.join(initDir, '.cursor', 'mcp.json'),
        JSON.stringify({ mcpServers: { existing: { command: 'echo' } } }, null, 2),
      );
      fs.writeFileSync(path.join(initDir, '.gitignore'), 'node_modules/\n');

      const result = runDevDockInit({ workspaceDir: initDir });
      assert.equal(result.gitignoreUpdated, true);
      assert.ok(result.updatedFiles.includes('.cursor/mcp.json'));
      assert.ok(result.updatedFiles.includes('.mcp.json'));
      assert.ok(result.updatedFiles.includes('.vscode/mcp.json'));

      const cursorCfg = JSON.parse(
        fs.readFileSync(path.join(initDir, '.cursor', 'mcp.json'), 'utf8'),
      ) as { mcpServers: Record<string, unknown> };
      assert.ok(cursorCfg.mcpServers.existing);
      assert.ok(cursorCfg.mcpServers.devdock);

      const gitignore = fs.readFileSync(path.join(initDir, '.gitignore'), 'utf8');
      assert.match(gitignore, /\.devdock\//);
    } finally {
      fs.rmSync(initDir, { recursive: true, force: true });
    }
  });
});
