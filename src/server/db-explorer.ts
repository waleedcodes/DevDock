import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client as PgClient } from 'pg';
import type { DbColumnInfo, DbFileRecord, DbQueryResult, DbTableInfo } from './types.js';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.turbo',
  'coverage',
]);

const DB_EXTENSIONS = new Set(['.db', '.sqlite', '.sqlite3']);

const READONLY_PREFIXES = ['SELECT', 'WITH', 'EXPLAIN', 'PRAGMA'];
const FORBIDDEN_KEYWORDS =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|VACUUM|REINDEX|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|GRANT|REVOKE|TRUNCATE|COPY)\b/i;

function quoteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

function isPostgresUrl(target: string): boolean {
  return /^postgres(ql)?:\/\//i.test(target.trim());
}

function maskPostgresUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const dbName = parsed.pathname.replace(/^\//, '') || 'postgres';
    const hostPort = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
    return `postgres://${hostPort}/${dbName}`;
  } catch {
    return 'postgres://localhost/db';
  }
}

function readEnvDatabaseUrls(workspaceDir: string): Array<{ url: string; source: string }> {
  const candidates = new Map<string, string>();
  const keys = ['DATABASE_URL', 'POSTGRES_URL', 'POSTGRESQL_URL'];

  for (const k of keys) {
    const val = process.env[k]?.trim();
    if (val && isPostgresUrl(val) && !candidates.has(val)) {
      candidates.set(val, `env:${k}`);
    }
  }

  for (const envFile of ['.env', '.env.local', '.env.development']) {
    const full = path.join(workspaceDir, envFile);
    if (!fs.existsSync(full)) continue;
    try {
      const content = fs.readFileSync(full, 'utf8');
      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx === -1) continue;
        const key = trimmed.slice(0, eqIdx).trim();
        if (!keys.includes(key)) continue;
        let value = trimmed.slice(eqIdx + 1).trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        if (isPostgresUrl(value) && !candidates.has(value)) {
          candidates.set(value, `${envFile}:${key}`);
        }
      }
    } catch {
      // Skip unreadable env files
    }
  }

  return Array.from(candidates.entries()).map(([url, source]) => ({ url, source }));
}

export class DbExplorerService {
  private readonly workspaceDir: string;
  private readonly internalDbPath: string;
  private readonly extraPostgresUrls: string[];

  constructor(workspaceDir: string, internalDbPath: string, extraPostgresUrls: string[] = []) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.internalDbPath = path.resolve(internalDbPath);
    this.extraPostgresUrls = extraPostgresUrls.filter(isPostgresUrl);
  }

  discoverDatabases(): DbFileRecord[] {
    const results: DbFileRecord[] = [];
    this.walk(this.workspaceDir, 0, 5, results);
    results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

    const seenPg = new Set<string>();
    for (const url of this.extraPostgresUrls) {
      if (seenPg.has(url)) continue;
      seenPg.add(url);
      results.push({
        id: url,
        engine: 'postgres',
        path: url,
        relativePath: maskPostgresUrl(url),
        name: maskPostgresUrl(url),
        sizeBytes: 0,
        modifiedAt: new Date().toISOString(),
        source: 'cli',
      });
    }

    for (const entry of readEnvDatabaseUrls(this.workspaceDir)) {
      if (seenPg.has(entry.url)) continue;
      seenPg.add(entry.url);
      results.push({
        id: entry.url,
        engine: 'postgres',
        path: entry.url,
        relativePath: maskPostgresUrl(entry.url),
        name: maskPostgresUrl(entry.url),
        sizeBytes: 0,
        modifiedAt: new Date().toISOString(),
        source: entry.source,
      });
    }

    return results;
  }

  private walk(dir: string, depth: number, maxDepth: number, results: DbFileRecord[]): void {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        this.walk(fullPath, depth + 1, maxDepth, results);
      } else if (entry.isFile()) {
        const resolvedFull = path.resolve(fullPath);
        if (resolvedFull === this.internalDbPath) continue;
        if (entry.name === 'devdock.db' && path.basename(dir) === '.devdock') continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!DB_EXTENSIONS.has(ext)) continue;
        try {
          const stat = fs.statSync(fullPath);
          const relPath = path.relative(this.workspaceDir, fullPath) || entry.name;
          results.push({
            id: relPath,
            engine: 'sqlite',
            path: fullPath,
            relativePath: relPath,
            name: entry.name,
            sizeBytes: stat.size,
            modifiedAt: stat.mtime.toISOString(),
          });
        } catch {
          // Skip unreadable files
        }
      }
    }
  }

  resolveSafeDbPath(requestedPath: string): string {
    const resolved = path.isAbsolute(requestedPath)
      ? path.resolve(requestedPath)
      : path.resolve(this.workspaceDir, requestedPath);

    const rel = path.relative(this.workspaceDir, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('Database path must be inside the workspace directory.');
    }
    if (resolved === this.internalDbPath) {
      throw new Error('Access to internal DevDock storage database is restricted.');
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new Error(`Database file not found: ${requestedPath}`);
    }
    return resolved;
  }

  async getSchema(requestedTarget: string): Promise<DbTableInfo[]> {
    if (isPostgresUrl(requestedTarget)) {
      return this.getPostgresSchema(requestedTarget);
    }

    const dbPath = this.resolveSafeDbPath(requestedTarget);
    const db = this.openReadOnlySqlite(dbPath);
    try {
      const tables = db
        .prepare(
          `SELECT name FROM sqlite_master
           WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
           ORDER BY name ASC`,
        )
        .all() as Array<{ name: string }>;

      return tables.map((t) => {
        const quoted = quoteIdent(t.name);
        const colRows = db.prepare(`PRAGMA table_info(${quoted})`).all() as Array<{
          cid: number;
          name: string;
          type: string;
          notnull: number;
          dflt_value: string | null;
          pk: number;
        }>;
        const countRow = db.prepare(`SELECT COUNT(*) as c FROM ${quoted}`).get() as { c: number };

        const columns: DbColumnInfo[] = colRows.map((c) => ({
          cid: Number(c.cid),
          name: String(c.name),
          type: String(c.type || 'ANY'),
          notnull: Boolean(c.notnull),
          defaultValue: c.dflt_value !== null ? String(c.dflt_value) : null,
          pk: Boolean(c.pk),
        }));

        return {
          name: t.name,
          rowCount: Number(countRow.c),
          columns,
        };
      });
    } finally {
      db.close();
    }
  }

  async getTableRows(
    requestedTarget: string,
    tableName: string,
    limit = 50,
    offset = 0,
  ): Promise<DbQueryResult> {
    if (isPostgresUrl(requestedTarget)) {
      return this.getPostgresTableRows(requestedTarget, tableName, limit, offset);
    }

    const dbPath = this.resolveSafeDbPath(requestedTarget);
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const safeOffset = Math.max(offset, 0);
    const db = this.openReadOnlySqlite(dbPath);
    try {
      const validTable = db
        .prepare(`SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?`)
        .get(tableName) as { name: string } | undefined;
      if (!validTable) {
        throw new Error(`Table not found: ${tableName}`);
      }

      const start = performance.now();
      const rows = db
        .prepare(`SELECT * FROM ${quoteIdent(validTable.name)} LIMIT ? OFFSET ?`)
        .all(safeLimit + 1, safeOffset) as Record<string, unknown>[];

      const truncated = rows.length > safeLimit;
      const sliced = truncated ? rows.slice(0, safeLimit) : rows;
      const columns =
        sliced.length > 0 ? Object.keys(sliced[0]) : this.getSqliteColumnNames(db, validTable.name);

      return {
        columns,
        rows: sliced.map(normalizeRowValues),
        rowCount: sliced.length,
        durationMs: Math.max(1, Math.round(performance.now() - start)),
        truncated,
      };
    } finally {
      db.close();
    }
  }

  async runReadOnlyQuery(
    requestedTarget: string,
    rawSql: string,
    maxRows = 200,
  ): Promise<DbQueryResult> {
    const sql = validateReadOnlySql(rawSql, isPostgresUrl(requestedTarget) ? 'postgres' : 'sqlite');
    if (isPostgresUrl(requestedTarget)) {
      return this.runPostgresReadOnlyQuery(requestedTarget, sql, maxRows);
    }

    const dbPath = this.resolveSafeDbPath(requestedTarget);
    const safeLimit = Math.min(Math.max(maxRows, 1), 500);

    const db = this.openReadOnlySqlite(dbPath);
    try {
      const start = performance.now();
      const stmt = db.prepare(sql);
      const allRows = stmt.all() as Record<string, unknown>[];
      const truncated = allRows.length > safeLimit;
      const sliced = truncated ? allRows.slice(0, safeLimit) : allRows;
      const columns = sliced.length > 0 ? Object.keys(sliced[0]) : [];

      return {
        columns,
        rows: sliced.map(normalizeRowValues),
        rowCount: sliced.length,
        durationMs: Math.max(1, Math.round(performance.now() - start)),
        truncated,
      };
    } finally {
      db.close();
    }
  }

  private async withPgReadOnly<T>(
    connString: string,
    fn: (client: PgClient) => Promise<T>,
  ): Promise<T> {
    const client = new PgClient({
      connectionString: connString,
      connectionTimeoutMillis: 5000,
      statement_timeout: 10_000,
    });
    await client.connect();
    try {
      await client.query('BEGIN READ ONLY');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  private async getPostgresSchema(connString: string): Promise<DbTableInfo[]> {
    return this.withPgReadOnly(connString, async (client) => {
      const tablesRes = await client.query<{ table_name: string }>(`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type IN ('BASE TABLE', 'VIEW')
        ORDER BY table_name ASC
      `);

      const colsRes = await client.query<{
        table_name: string;
        ordinal_position: number;
        column_name: string;
        data_type: string;
        is_nullable: string;
        column_default: string | null;
      }>(`
        SELECT table_name, ordinal_position, column_name, data_type, is_nullable, column_default
        FROM information_schema.columns
        WHERE table_schema = 'public'
        ORDER BY table_name, ordinal_position
      `);

      const pkRes = await client.query<{ table_name: string; column_name: string }>(`
        SELECT tc.table_name, kcu.column_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON tc.constraint_name = kcu.constraint_name
          AND tc.table_schema = kcu.table_schema
        WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = 'public'
      `);

      const pkSet = new Set(pkRes.rows.map((r) => `${r.table_name}.${r.column_name}`));
      const tables: DbTableInfo[] = [];

      for (const row of tablesRes.rows) {
        const countRes = await client.query<{ c: string }>(
          `SELECT COUNT(*)::text AS c FROM "public".${quoteIdent(row.table_name)}`,
        );
        const columns: DbColumnInfo[] = colsRes.rows
          .filter((c) => c.table_name === row.table_name)
          .map((c) => ({
            cid: Number(c.ordinal_position) - 1,
            name: c.column_name,
            type: c.data_type,
            notnull: c.is_nullable === 'NO',
            defaultValue: c.column_default,
            pk: pkSet.has(`${row.table_name}.${c.column_name}`),
          }));

        tables.push({
          name: row.table_name,
          rowCount: Number(countRes.rows[0]?.c ?? 0),
          columns,
        });
      }

      return tables;
    });
  }

  private async getPostgresTableRows(
    connString: string,
    tableName: string,
    limit = 50,
    offset = 0,
  ): Promise<DbQueryResult> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const safeOffset = Math.max(offset, 0);

    return this.withPgReadOnly(connString, async (client) => {
      const check = await client.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1`,
        [tableName],
      );
      if (check.rows.length === 0) {
        throw new Error(`Table not found: ${tableName}`);
      }

      const start = performance.now();
      const res = await client.query<Record<string, unknown>>(
        `SELECT * FROM "public".${quoteIdent(tableName)} LIMIT $1 OFFSET $2`,
        [safeLimit + 1, safeOffset],
      );

      const truncated = res.rows.length > safeLimit;
      const sliced = truncated ? res.rows.slice(0, safeLimit) : res.rows;
      const columns = res.fields.map((f) => f.name);

      return {
        columns,
        rows: sliced.map(normalizeRowValues),
        rowCount: sliced.length,
        durationMs: Math.max(1, Math.round(performance.now() - start)),
        truncated,
      };
    });
  }

  private async runPostgresReadOnlyQuery(
    connString: string,
    sql: string,
    maxRows = 200,
  ): Promise<DbQueryResult> {
    const safeLimit = Math.min(Math.max(maxRows, 1), 500);
    return this.withPgReadOnly(connString, async (client) => {
      const start = performance.now();
      const res = await client.query<Record<string, unknown>>(sql);
      const truncated = res.rows.length > safeLimit;
      const sliced = truncated ? res.rows.slice(0, safeLimit) : res.rows;
      const columns = res.fields.map((f) => f.name);

      return {
        columns,
        rows: sliced.map(normalizeRowValues),
        rowCount: sliced.length,
        durationMs: Math.max(1, Math.round(performance.now() - start)),
        truncated,
      };
    });
  }

  private getSqliteColumnNames(db: DatabaseSync, tableName: string): string[] {
    const cols = db.prepare(`PRAGMA table_info(${quoteIdent(tableName)})`).all() as Array<{
      name: string;
    }>;
    return cols.map((c) => c.name);
  }

  private openReadOnlySqlite(dbPath: string): DatabaseSync {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA query_only = ON;');
    return db;
  }
}

export function validateReadOnlySql(rawSql: string, engine: 'sqlite' | 'postgres' = 'sqlite'): string {
  const cleaned = rawSql
    .replace(/--.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .trim();

  if (!cleaned) {
    throw new Error('SQL query cannot be empty.');
  }

  const withoutTrailingSemi = cleaned.endsWith(';') ? cleaned.slice(0, -1).trim() : cleaned;
  if (withoutTrailingSemi.includes(';')) {
    throw new Error('Only single read-only SQL statements are allowed.');
  }

  const allowed = engine === 'postgres' ? ['SELECT', 'WITH', 'EXPLAIN', 'SHOW'] : READONLY_PREFIXES;
  const firstWord = withoutTrailingSemi.split(/\s+/)[0]?.toUpperCase() ?? '';
  if (!allowed.includes(firstWord)) {
    throw new Error(`Only read-only queries (${allowed.join(', ')}) are allowed.`);
  }

  if (firstWord === 'PRAGMA' && withoutTrailingSemi.includes('=')) {
    throw new Error('Modifying PRAGMA values is not allowed in read-only mode.');
  }

  if (FORBIDDEN_KEYWORDS.test(withoutTrailingSemi)) {
    throw new Error('Write or schema-modifying SQL statements are blocked in read-only mode.');
  }

  return withoutTrailingSemi;
}

function normalizeRowValues(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === 'bigint') {
      out[k] = Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
    } else if (v instanceof Uint8Array) {
      out[k] = `<Buffer ${v.byteLength} bytes>`;
    } else if (v instanceof Date) {
      out[k] = v.toISOString();
    } else {
      out[k] = v;
    }
  }
  return out;
}
