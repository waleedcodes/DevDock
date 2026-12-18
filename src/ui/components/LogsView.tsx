import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Search, Terminal, Trash2 } from 'lucide-react';
import type { LogLevel, LogRecord } from '../types.js';
import { formatTime } from '../utils.js';

interface LogsViewProps {
  logs: LogRecord[];
  onClear: () => Promise<void>;
}

const LEVEL_STYLES: Record<LogLevel, string> = {
  error: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  warn: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  info: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
  debug: 'bg-slate-700/40 text-slate-400 border-slate-700',
};

export function LogsView({ logs, onClear }: LogsViewProps) {
  const [level, setLevel] = useState<LogLevel | 'all'>('all');
  const [search, setSearch] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((log) => {
      if (level !== 'all' && log.level !== level) return false;
      if (!q) return true;
      return (
        log.message.toLowerCase().includes(q) ||
        log.source.toLowerCase().includes(q) ||
        log.raw.toLowerCase().includes(q)
      );
    });
  }, [logs, level, search]);

  const counts = useMemo(() => {
    const acc = { all: logs.length, error: 0, warn: 0, info: 0, debug: 0 };
    for (const log of logs) {
      acc[log.level] += 1;
    }
    return acc;
  }, [logs]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0f131c] px-4 py-2.5">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1 max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter logs by text, source, or JSON field..."
              className="w-full rounded-lg border border-slate-800 bg-[#0b0e14] py-1.5 pl-9 pr-3 text-sm text-slate-200 placeholder-slate-500 outline-none focus:border-blue-500/60"
            />
          </div>

          <div className="flex items-center gap-1">
            {(['all', 'error', 'warn', 'info', 'debug'] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                onClick={() => setLevel(lvl)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium uppercase transition ${
                  level === lvl
                    ? 'bg-slate-800 text-slate-100 border border-slate-700'
                    : 'text-slate-400 hover:bg-slate-800/50 hover:text-slate-200'
                }`}
              >
                {lvl} <span className="ml-1 font-mono text-[10px] text-slate-500">{counts[lvl]}</span>
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={() => void onClear()}
          disabled={logs.length === 0}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-40"
        >
          <Trash2 className="h-3.5 w-3.5" />
          Clear
        </button>
      </div>

      {/* Log Stream */}
      <div className="min-h-0 flex-1 overflow-y-auto bg-[#0b0e14]">
        {filtered.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center p-6 text-center">
            <Terminal className="mb-3 h-10 w-10 text-slate-600" />
            <p className="text-sm font-medium text-slate-300">No logs captured yet</p>
            <p className="mt-1 max-w-md text-xs text-slate-500">
              Run your app via <code className="text-slate-300">npx devdock-mcp run -- npm run dev</code>{' '}
              or send logs via <code className="text-slate-300">POST /api/logs</code>.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-800/50 font-mono text-xs">
            {filtered.map((log) => {
              const hasFields = log.fields !== null && Object.keys(log.fields).length > 0;
              const isExpanded = Boolean(expandedIds[log.id]);

              return (
                <div key={log.id} className="px-4 py-2 hover:bg-slate-900/50">
                  <div className="flex items-start gap-2.5">
                    <button
                      type="button"
                      disabled={!hasFields}
                      onClick={() => toggleExpand(log.id)}
                      className="mt-0.5 text-slate-500 hover:text-slate-300 disabled:opacity-20"
                      title={hasFields ? 'Toggle structured fields' : undefined}
                    >
                      {isExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <span className="shrink-0 text-slate-500">{formatTime(log.timestamp)}</span>
                    <span
                      className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                        LEVEL_STYLES[log.level]
                      }`}
                    >
                      {log.level}
                    </span>
                    <span className="shrink-0 rounded bg-slate-800/80 px-1.5 py-0.5 text-[11px] text-slate-300">
                      {log.source}
                    </span>
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-slate-200">
                      {log.message}
                    </span>
                  </div>

                  {isExpanded && log.fields && (
                    <pre className="mt-2 ml-8 overflow-x-auto rounded-md border border-slate-800 bg-[#111622] p-3 text-[11px] text-slate-300">
                      {JSON.stringify(log.fields, null, 2)}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
