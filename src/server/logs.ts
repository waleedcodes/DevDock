import { randomUUID } from 'node:crypto';
import type { DevDockEventBus } from './events.js';
import type { DevDockStorage } from './storage.js';
import type { LogLevel, LogRecord } from './types.js';

// eslint-disable-next-line no-control-regex
const ANSI_REGEX = /\u001b\[[0-9;]*[a-zA-Z]/g;

export function stripAnsi(input: string): string {
  return input.replace(ANSI_REGEX, '');
}

function normalizeLevel(rawLevel: unknown, fallbackText: string, defaultLevel: LogLevel): LogLevel {
  if (typeof rawLevel === 'number') {
    if (rawLevel >= 50) return 'error';
    if (rawLevel >= 40) return 'warn';
    if (rawLevel >= 30) return 'info';
    return 'debug';
  }
  if (typeof rawLevel === 'string') {
    const l = rawLevel.toLowerCase().trim();
    if (['error', 'err', 'fatal', 'critical', 'crit'].includes(l)) return 'error';
    if (['warn', 'warning'].includes(l)) return 'warn';
    if (['debug', 'trace', 'verbose'].includes(l)) return 'debug';
    if (['info', 'log', 'notice'].includes(l)) return 'info';
  }

  const lower = fallbackText.toLowerCase();
  if (/\b(error|err|fatal|exception|unhandled|traceback|panic)\b/.test(lower)) return 'error';
  if (/\b(warn|warning|deprecated)\b/.test(lower)) return 'warn';
  if (/\b(debug|trace)\b/.test(lower)) return 'debug';
  return defaultLevel;
}

function parseTimestamp(rawTime: unknown): string {
  if (typeof rawTime === 'number' && Number.isFinite(rawTime)) {
    const ms = rawTime > 1e12 ? rawTime : rawTime * 1000;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof rawTime === 'string' && rawTime.trim()) {
    const d = new Date(rawTime);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

export function parseLogLine(
  rawLine: string,
  options?: { source?: string; defaultLevel?: LogLevel },
): Omit<LogRecord, 'id'> {
  const clean = stripAnsi(rawLine).trimEnd();
  const source = options?.source?.trim() || 'app';
  const defaultLevel = options?.defaultLevel ?? 'info';

  const trimmed = clean.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const level = normalizeLevel(
          parsed.level ?? parsed.severity ?? parsed.lvl,
          trimmed,
          defaultLevel,
        );
        const msgCandidate = parsed.msg ?? parsed.message ?? parsed.error;
        const message =
          typeof msgCandidate === 'string'
            ? msgCandidate
            : msgCandidate !== undefined
              ? JSON.stringify(msgCandidate)
              : trimmed;

        const timestamp = parseTimestamp(
          parsed.time ?? parsed.timestamp ?? parsed['@timestamp'] ?? parsed.ts,
        );

        return {
          level,
          source: typeof parsed.source === 'string' ? parsed.source : source,
          message,
          raw: clean,
          fields: parsed,
          timestamp,
        };
      }
    } catch {
      // Fall through to plain-text parsing
    }
  }

  return {
    level: normalizeLevel(undefined, clean, defaultLevel),
    source,
    message: clean,
    raw: clean,
    fields: null,
    timestamp: new Date().toISOString(),
  };
}

export class LogService {
  constructor(
    private readonly storage: DevDockStorage,
    private readonly events: DevDockEventBus,
  ) {}

  ingestLine(rawLine: string, options?: { source?: string; defaultLevel?: LogLevel }): LogRecord | null {
    if (!rawLine.trim()) return null;
    const parsed = parseLogLine(rawLine, options);
    const record: LogRecord = {
      id: randomUUID(),
      ...parsed,
    };
    this.storage.insertLog(record);
    this.events.emit({ type: 'log:new', payload: record });
    return record;
  }

  ingestStructured(input: {
    message: string;
    level?: LogLevel;
    source?: string;
    fields?: Record<string, unknown> | null;
    timestamp?: string;
  }): LogRecord {
    const record: LogRecord = {
      id: randomUUID(),
      level: input.level ?? normalizeLevel(undefined, input.message, 'info'),
      source: input.source?.trim() || 'api',
      message: stripAnsi(input.message),
      raw: input.fields
        ? JSON.stringify({ level: input.level ?? 'info', msg: input.message, ...input.fields })
        : stripAnsi(input.message),
      fields: input.fields ?? null,
      timestamp: parseTimestamp(input.timestamp),
    };
    this.storage.insertLog(record);
    this.events.emit({ type: 'log:new', payload: record });
    return record;
  }
}
