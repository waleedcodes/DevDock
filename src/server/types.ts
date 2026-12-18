export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

export interface EmailAttachmentMeta {
  id: string;
  filename: string;
  contentType: string;
  size: number;
}

export interface EmailAttachment extends EmailAttachmentMeta {
  contentBase64: string;
}

export interface EmailExtractedData {
  otps: string[];
  links: string[];
}

export interface EmailRecord {
  id: string;
  messageId: string;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string | null;
  html: string | null;
  headers: Record<string, string>;
  raw: string;
  attachments: EmailAttachmentMeta[];
  extracted: EmailExtractedData;
  sizeBytes: number;
  createdAt: string;
}

export interface WebhookSignatureInfo {
  provider: 'stripe' | 'github' | 'shopify' | 'svix' | 'unknown';
  headerName: string | null;
  verified: boolean | null;
  reason: string;
}

export interface WebhookChannelConfig {
  channel: string;
  secret: string | null;
  responseStatus: number;
  responseBody: string | null;
  delayMs: number;
  updatedAt: string;
}

export interface WebhookReplayRecord {
  id: string;
  webhookId: string;
  targetUrl: string;
  status: number | null;
  durationMs: number;
  responseHeaders: Record<string, string>;
  responseBody: string | null;
  error: string | null;
  createdAt: string;
}

export interface WebhookRecord {
  id: string;
  channel: string;
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: string;
  jsonBody: unknown | null;
  sourceIp: string;
  contentType: string;
  signature: WebhookSignatureInfo;
  replays: WebhookReplayRecord[];
  createdAt: string;
}

export interface LogRecord {
  id: string;
  level: LogLevel;
  source: string;
  message: string;
  raw: string;
  fields: Record<string, unknown> | null;
  timestamp: string;
}

export type DbEngine = 'sqlite' | 'postgres';

export interface DbFileRecord {
  id: string;
  engine: DbEngine;
  path: string;
  relativePath: string;
  name: string;
  sizeBytes: number;
  modifiedAt: string;
  source?: string;
}

export interface DbColumnInfo {
  cid: number;
  name: string;
  type: string;
  notnull: boolean;
  defaultValue: string | null;
  pk: boolean;
}

export interface DbTableInfo {
  name: string;
  rowCount: number;
  columns: DbColumnInfo[];
}

export interface DbQueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  durationMs: number;
  truncated: boolean;
}

export interface DevDockStats {
  emails: number;
  webhooks: number;
  logs: number;
  databases: number;
}

export interface DevDockConfig {
  httpPort: number;
  smtpPort: number;
  host: string;
  workspaceDir: string;
  dataDir: string;
  dbPath: string;
  defaultReplayTarget?: string;
}

export type SseEvent =
  | { type: 'email:new'; payload: EmailRecord }
  | { type: 'email:clear'; payload: Record<string, never> }
  | { type: 'webhook:new'; payload: WebhookRecord }
  | { type: 'webhook:replayed'; payload: WebhookReplayRecord }
  | { type: 'webhook:clear'; payload: Record<string, never> }
  | { type: 'log:new'; payload: LogRecord }
  | { type: 'log:clear'; payload: Record<string, never> }
  | { type: 'stats:update'; payload: DevDockStats };
