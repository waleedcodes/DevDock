import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type {
  EmailAttachment,
  EmailAttachmentMeta,
  EmailExtractedData,
  EmailRecord,
  LogLevel,
  LogRecord,
  WebhookChannelConfig,
  WebhookRecord,
  WebhookReplayRecord,
  WebhookSignatureInfo,
} from './types.js';

export interface StorageOptions {
  dbPath: string;
  maxEmails?: number;
  maxWebhooks?: number;
  maxLogs?: number;
}

export class DevDockStorage {
  private readonly db: DatabaseSync;
  private readonly maxEmails: number;
  private readonly maxWebhooks: number;
  private readonly maxLogs: number;

  constructor(options: StorageOptions) {
    if (options.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(options.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(options.dbPath);
    this.maxEmails = options.maxEmails ?? 300;
    this.maxWebhooks = options.maxWebhooks ?? 500;
    this.maxLogs = options.maxLogs ?? 2000;

    if (options.dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
    this.ensureSchemaMigrations();
  }

  private ensureSchemaMigrations(): void {
    const cols = this.db.prepare(`PRAGMA table_info(webhooks)`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'signature_json')) {
      this.db.exec(
        `ALTER TABLE webhooks ADD COLUMN signature_json TEXT NOT NULL DEFAULT '{"provider":"unknown","headerName":null,"verified":null,"reason":"Not checked"}'`,
      );
    }
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS emails (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        sender TEXT NOT NULL,
        recipients_to TEXT NOT NULL,
        recipients_cc TEXT NOT NULL,
        recipients_bcc TEXT NOT NULL,
        subject TEXT NOT NULL,
        text_body TEXT,
        html_body TEXT,
        headers_json TEXT NOT NULL,
        raw_body TEXT NOT NULL,
        attachments_json TEXT NOT NULL,
        extracted_json TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_emails_created_at ON emails(created_at DESC);

      CREATE TABLE IF NOT EXISTS email_attachments (
        id TEXT PRIMARY KEY,
        email_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        content_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        content_base64 TEXT NOT NULL,
        FOREIGN KEY (email_id) REFERENCES emails(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS webhooks (
        id TEXT PRIMARY KEY,
        channel TEXT NOT NULL,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        query_json TEXT NOT NULL,
        headers_json TEXT NOT NULL,
        body TEXT NOT NULL,
        json_body TEXT,
        source_ip TEXT NOT NULL,
        content_type TEXT NOT NULL,
        signature_json TEXT NOT NULL DEFAULT '{"provider":"unknown","headerName":null,"verified":null,"reason":"Not checked"}',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_webhooks_created_at ON webhooks(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_webhooks_channel ON webhooks(channel);

      CREATE TABLE IF NOT EXISTS webhook_channel_configs (
        channel TEXT PRIMARY KEY,
        secret TEXT,
        response_status INTEGER NOT NULL DEFAULT 200,
        response_body TEXT,
        delay_ms INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS webhook_replays (
        id TEXT PRIMARY KEY,
        webhook_id TEXT NOT NULL,
        target_url TEXT NOT NULL,
        status INTEGER,
        duration_ms INTEGER NOT NULL,
        response_headers_json TEXT NOT NULL,
        response_body TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (webhook_id) REFERENCES webhooks(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_replays_webhook_id ON webhook_replays(webhook_id);

      CREATE TABLE IF NOT EXISTS logs (
        id TEXT PRIMARY KEY,
        level TEXT NOT NULL,
        source TEXT NOT NULL,
        message TEXT NOT NULL,
        raw TEXT NOT NULL,
        fields_json TEXT,
        timestamp TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON logs(timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_logs_level ON logs(level);
    `);
  }

  insertEmail(record: EmailRecord, attachments: EmailAttachment[]): void {
    const insertEmailStmt = this.db.prepare(`
      INSERT INTO emails (
        id, message_id, sender, recipients_to, recipients_cc, recipients_bcc,
        subject, text_body, html_body, headers_json, raw_body,
        attachments_json, extracted_json, size_bytes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertEmailStmt.run(
      record.id,
      record.messageId,
      record.from,
      JSON.stringify(record.to),
      JSON.stringify(record.cc),
      JSON.stringify(record.bcc),
      record.subject,
      record.text,
      record.html,
      JSON.stringify(record.headers),
      record.raw,
      JSON.stringify(record.attachments),
      JSON.stringify(record.extracted),
      record.sizeBytes,
      record.createdAt,
    );

    if (attachments.length > 0) {
      const insertAttStmt = this.db.prepare(`
        INSERT INTO email_attachments (
          id, email_id, filename, content_type, size_bytes, content_base64
        ) VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const att of attachments) {
        insertAttStmt.run(
          att.id,
          record.id,
          att.filename,
          att.contentType,
          att.size,
          att.contentBase64,
        );
      }
    }

    this.pruneTable('emails', 'created_at', this.maxEmails);
  }

  listEmails(options?: { search?: string; limit?: number }): EmailRecord[] {
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
    const search = options?.search?.trim();
    const rows = search
      ? this.db
          .prepare(
            `SELECT * FROM emails
             WHERE subject LIKE ? OR sender LIKE ? OR recipients_to LIKE ? OR text_body LIKE ?
             ORDER BY created_at DESC LIMIT ?`,
          )
          .all(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, limit)
      : this.db
          .prepare(`SELECT * FROM emails ORDER BY created_at DESC LIMIT ?`)
          .all(limit);

    return (rows as Record<string, unknown>[]).map((row) => this.mapEmailRow(row));
  }

  getEmail(id: string): EmailRecord | null {
    const row = this.db.prepare(`SELECT * FROM emails WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapEmailRow(row) : null;
  }

  getEmailAttachment(emailId: string, attachmentId: string): EmailAttachment | null {
    const row = this.db
      .prepare(
        `SELECT id, filename, content_type, size_bytes, content_base64
         FROM email_attachments WHERE email_id = ? AND id = ?`,
      )
      .get(emailId, attachmentId) as Record<string, unknown> | undefined;

    if (!row) return null;
    return {
      id: String(row.id),
      filename: String(row.filename),
      contentType: String(row.content_type),
      size: Number(row.size_bytes),
      contentBase64: String(row.content_base64),
    };
  }

  clearEmails(): void {
    this.db.exec('DELETE FROM email_attachments; DELETE FROM emails;');
  }

  insertWebhook(record: WebhookRecord): void {
    this.db
      .prepare(
        `INSERT INTO webhooks (
          id, channel, method, path, query_json, headers_json,
          body, json_body, source_ip, content_type, signature_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.channel,
        record.method,
        record.path,
        JSON.stringify(record.query),
        JSON.stringify(record.headers),
        record.body,
        record.jsonBody !== null ? JSON.stringify(record.jsonBody) : null,
        record.sourceIp,
        record.contentType,
        JSON.stringify(record.signature),
        record.createdAt,
      );

    this.pruneTable('webhooks', 'created_at', this.maxWebhooks);
  }

  upsertWebhookChannelConfig(config: WebhookChannelConfig): void {
    this.db
      .prepare(
        `INSERT INTO webhook_channel_configs (
          channel, secret, response_status, response_body, delay_ms, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(channel) DO UPDATE SET
          secret = excluded.secret,
          response_status = excluded.response_status,
          response_body = excluded.response_body,
          delay_ms = excluded.delay_ms,
          updated_at = excluded.updated_at`,
      )
      .run(
        config.channel,
        config.secret,
        config.responseStatus,
        config.responseBody,
        config.delayMs,
        config.updatedAt,
      );
  }

  getWebhookChannelConfig(channel: string): WebhookChannelConfig | null {
    const row = this.db
      .prepare(`SELECT * FROM webhook_channel_configs WHERE channel = ?`)
      .get(channel) as Record<string, unknown> | undefined;
    return row ? this.mapChannelConfig(row) : null;
  }

  listWebhookChannelConfigs(): WebhookChannelConfig[] {
    const rows = this.db
      .prepare(`SELECT * FROM webhook_channel_configs ORDER BY channel ASC`)
      .all() as Record<string, unknown>[];
    return rows.map((row) => this.mapChannelConfig(row));
  }

  private mapChannelConfig(row: Record<string, unknown>): WebhookChannelConfig {
    return {
      channel: String(row.channel),
      secret: row.secret !== null ? String(row.secret) : null,
      responseStatus: Number(row.response_status),
      responseBody: row.response_body !== null ? String(row.response_body) : null,
      delayMs: Number(row.delay_ms),
      updatedAt: String(row.updated_at),
    };
  }

  insertWebhookReplay(replay: WebhookReplayRecord): void {
    this.db
      .prepare(
        `INSERT INTO webhook_replays (
          id, webhook_id, target_url, status, duration_ms,
          response_headers_json, response_body, error, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        replay.id,
        replay.webhookId,
        replay.targetUrl,
        replay.status,
        replay.durationMs,
        JSON.stringify(replay.responseHeaders),
        replay.responseBody,
        replay.error,
        replay.createdAt,
      );
  }

  listWebhooks(options?: {
    channel?: string;
    method?: string;
    search?: string;
    limit?: number;
  }): WebhookRecord[] {
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
    const clauses: string[] = [];
    const params: (string | number)[] = [];

    if (options?.channel) {
      clauses.push('channel = ?');
      params.push(options.channel);
    }
    if (options?.method) {
      clauses.push('UPPER(method) = UPPER(?)');
      params.push(options.method);
    }
    if (options?.search?.trim()) {
      const q = `%${options.search.trim()}%`;
      clauses.push('(channel LIKE ? OR path LIKE ? OR body LIKE ? OR headers_json LIKE ?)');
      params.push(q, q, q, q);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(limit);

    const rows = this.db
      .prepare(`SELECT * FROM webhooks ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params) as Record<string, unknown>[];

    return rows.map((row) => this.mapWebhookRow(row));
  }

  getWebhook(id: string): WebhookRecord | null {
    const row = this.db.prepare(`SELECT * FROM webhooks WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapWebhookRow(row) : null;
  }

  clearWebhooks(): void {
    this.db.exec('DELETE FROM webhook_replays; DELETE FROM webhooks;');
  }

  insertLog(record: LogRecord): void {
    this.db
      .prepare(
        `INSERT INTO logs (id, level, source, message, raw, fields_json, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.level,
        record.source,
        record.message,
        record.raw,
        record.fields ? JSON.stringify(record.fields) : null,
        record.timestamp,
      );

    this.pruneTable('logs', 'timestamp', this.maxLogs);
  }

  listLogs(options?: {
    level?: LogLevel | 'all';
    source?: string;
    search?: string;
    limit?: number;
  }): LogRecord[] {
    const limit = Math.min(Math.max(options?.limit ?? 250, 1), 2000);
    const clauses: string[] = [];
    const params: (string | number)[] = [];

    if (options?.level && options.level !== 'all') {
      clauses.push('level = ?');
      params.push(options.level);
    }
    if (options?.source) {
      clauses.push('source = ?');
      params.push(options.source);
    }
    if (options?.search?.trim()) {
      const q = `%${options.search.trim()}%`;
      clauses.push('(message LIKE ? OR raw LIKE ? OR source LIKE ?)');
      params.push(q, q, q);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(limit);

    const rows = this.db
      .prepare(`SELECT * FROM logs ${where} ORDER BY timestamp DESC LIMIT ?`)
      .all(...params) as Record<string, unknown>[];

    return rows.map((row) => ({
      id: String(row.id),
      level: String(row.level) as LogLevel,
      source: String(row.source),
      message: String(row.message),
      raw: String(row.raw),
      fields: row.fields_json ? (JSON.parse(String(row.fields_json)) as Record<string, unknown>) : null,
      timestamp: String(row.timestamp),
    }));
  }

  clearLogs(): void {
    this.db.exec('DELETE FROM logs;');
  }

  getCounts(): { emails: number; webhooks: number; logs: number } {
    const emails = Number(
      (this.db.prepare('SELECT COUNT(*) as c FROM emails').get() as { c: number }).c,
    );
    const webhooks = Number(
      (this.db.prepare('SELECT COUNT(*) as c FROM webhooks').get() as { c: number }).c,
    );
    const logs = Number(
      (this.db.prepare('SELECT COUNT(*) as c FROM logs').get() as { c: number }).c,
    );
    return { emails, webhooks, logs };
  }

  close(): void {
    this.db.close();
  }

  private pruneTable(table: string, orderCol: string, maxRows: number): void {
    const countRow = this.db.prepare(`SELECT COUNT(*) as c FROM ${table}`).get() as { c: number };
    if (countRow.c > maxRows) {
      const toDelete = countRow.c - maxRows;
      this.db
        .prepare(
          `DELETE FROM ${table} WHERE id IN (
            SELECT id FROM ${table} ORDER BY ${orderCol} ASC LIMIT ?
          )`,
        )
        .run(toDelete);
    }
  }

  private mapEmailRow(row: Record<string, unknown>): EmailRecord {
    return {
      id: String(row.id),
      messageId: String(row.message_id),
      from: String(row.sender),
      to: JSON.parse(String(row.recipients_to)) as string[],
      cc: JSON.parse(String(row.recipients_cc)) as string[],
      bcc: JSON.parse(String(row.recipients_bcc)) as string[],
      subject: String(row.subject),
      text: row.text_body !== null ? String(row.text_body) : null,
      html: row.html_body !== null ? String(row.html_body) : null,
      headers: JSON.parse(String(row.headers_json)) as Record<string, string>,
      raw: String(row.raw_body),
      attachments: JSON.parse(String(row.attachments_json)) as EmailAttachmentMeta[],
      extracted: JSON.parse(String(row.extracted_json)) as EmailExtractedData,
      sizeBytes: Number(row.size_bytes),
      createdAt: String(row.created_at),
    };
  }

  private mapWebhookRow(row: Record<string, unknown>): WebhookRecord {
    const id = String(row.id);
    const replayRows = this.db
      .prepare(`SELECT * FROM webhook_replays WHERE webhook_id = ? ORDER BY created_at DESC`)
      .all(id) as Record<string, unknown>[];

    const replays: WebhookReplayRecord[] = replayRows.map((r) => ({
      id: String(r.id),
      webhookId: String(r.webhook_id),
      targetUrl: String(r.target_url),
      status: r.status !== null ? Number(r.status) : null,
      durationMs: Number(r.duration_ms),
      responseHeaders: JSON.parse(String(r.response_headers_json)) as Record<string, string>,
      responseBody: r.response_body !== null ? String(r.response_body) : null,
      error: r.error !== null ? String(r.error) : null,
      createdAt: String(r.created_at),
    }));

    return {
      id,
      channel: String(row.channel),
      method: String(row.method),
      path: String(row.path),
      query: JSON.parse(String(row.query_json)) as Record<string, string>,
      headers: JSON.parse(String(row.headers_json)) as Record<string, string>,
      body: String(row.body),
      jsonBody: row.json_body !== null ? JSON.parse(String(row.json_body)) : null,
      sourceIp: String(row.source_ip),
      contentType: String(row.content_type),
      signature: row.signature_json
        ? (JSON.parse(String(row.signature_json)) as WebhookSignatureInfo)
        : { provider: 'unknown', headerName: null, verified: null, reason: 'Not checked' },
      replays,
      createdAt: String(row.created_at),
    };
  }
}
