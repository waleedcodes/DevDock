import { useCallback, useEffect, useState } from 'react';
import { Database, Play, RefreshCw, Table2 } from 'lucide-react';
import type { DbFileRecord, DbQueryResult, DbTableInfo } from '../types.js';
import { formatBytes } from '../utils.js';

interface DbExplorerViewProps {
  onDbCountChange?: (count: number) => void;
}

export function DbExplorerView({ onDbCountChange }: DbExplorerViewProps) {
  const [files, setFiles] = useState<DbFileRecord[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>('');
  const [tables, setTables] = useState<DbTableInfo[]>([]);
  const [selectedTable, setSelectedTable] = useState<string>('');
  const [mode, setMode] = useState<'browse' | 'sql'>('browse');
  const [sql, setSql] = useState<string>('SELECT name, type FROM sqlite_master WHERE type IN (\'table\', \'view\');');
  const [result, setResult] = useState<DbQueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadFiles = useCallback(async () => {
    const res = await fetch('/api/db/files');
    const data = (await res.json()) as { files: DbFileRecord[] };
    setFiles(data.files);
    onDbCountChange?.(data.files.length);
    if (data.files.length > 0) {
      setSelectedPath((prev) =>
        prev && data.files.some((f) => f.path === prev) ? prev : data.files[0].path,
      );
    } else {
      setSelectedPath('');
      setTables([]);
      setResult(null);
    }
  }, [onDbCountChange]);

  const loadSchema = useCallback(async (dbPath: string) => {
    if (!dbPath) return;
    setError(null);
    const res = await fetch(`/api/db/schema?path=${encodeURIComponent(dbPath)}`);
    const data = (await res.json()) as { tables?: DbTableInfo[]; error?: string };
    if (!res.ok || data.error) {
      setError(data.error ?? 'Failed to load schema');
      setTables([]);
      return;
    }
    const nextTables = data.tables ?? [];
    setTables(nextTables);
    if (nextTables.length > 0) {
      setSelectedTable((prev) =>
        prev && nextTables.some((t) => t.name === prev) ? prev : nextTables[0].name,
      );
    } else {
      setSelectedTable('');
      setResult(null);
    }
  }, []);

  const loadTableRows = useCallback(async (dbPath: string, tableName: string) => {
    if (!dbPath || !tableName) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/db/rows?path=${encodeURIComponent(dbPath)}&table=${encodeURIComponent(tableName)}&limit=100`,
      );
      const data = (await res.json()) as DbQueryResult & { error?: string };
      if (!res.ok || data.error) {
        setError(data.error ?? 'Failed to fetch rows');
        return;
      }
      setResult(data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  useEffect(() => {
    if (selectedPath) {
      void loadSchema(selectedPath);
    }
  }, [selectedPath, loadSchema]);

  useEffect(() => {
    if (
      mode === 'browse' &&
      selectedPath &&
      selectedTable &&
      tables.some((t) => t.name === selectedTable)
    ) {
      void loadTableRows(selectedPath, selectedTable);
    }
  }, [mode, selectedPath, selectedTable, tables, loadTableRows]);

  const runSql = async () => {
    if (!selectedPath || !sql.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/db/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: selectedPath, sql }),
      });
      const data = (await res.json()) as DbQueryResult & { error?: string };
      if (!res.ok || data.error) {
        setError(data.error ?? 'Query failed');
        return;
      }
      setResult(data);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0f131c] px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Database className="h-4 w-4 text-blue-400" />
          <select
            value={selectedPath}
            onChange={(e) => {
              setSelectedPath(e.target.value);
              setSelectedTable('');
              setTables([]);
              setResult(null);
              setError(null);
            }}
            disabled={files.length === 0}
            className="rounded-lg border border-slate-800 bg-[#0b0e14] px-3 py-1.5 font-mono text-xs text-slate-200 outline-none focus:border-blue-500/60"
          >
            {files.length === 0 ? (
              <option value="">No local SQLite files discovered</option>
            ) : (
              files.map((f) => (
                <option key={f.id} value={f.path}>
                  [{f.engine.toUpperCase()}] {f.relativePath}
                  {f.engine === 'sqlite' ? ` (${formatBytes(f.sizeBytes)})` : ''}
                </option>
              ))
            )}
          </select>
          <button
            type="button"
            onClick={() => void loadFiles()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
            title="Re-scan workspace for .db / .sqlite files"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Scan
          </button>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0b0e14] p-0.5">
          <button
            type="button"
            onClick={() => setMode('browse')}
            className={`rounded-md px-3 py-1 text-xs font-medium transition ${
              mode === 'browse' ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Browse Tables
          </button>
          <button
            type="button"
            onClick={() => setMode('sql')}
            className={`rounded-md px-3 py-1 text-xs font-medium transition ${
              mode === 'sql' ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Read-Only SQL
          </button>
        </div>
      </div>

      {files.length === 0 ? (
        <div className="flex h-full flex-col items-center justify-center p-6 text-center">
          <Database className="mb-3 h-10 w-10 text-slate-600" />
          <p className="text-sm font-medium text-slate-300">No SQLite databases found in workspace</p>
          <p className="mt-1 max-w-md text-xs text-slate-500">
            DevDock auto-discovers <code className="text-slate-300">.db</code>,{' '}
            <code className="text-slate-300">.sqlite</code>, and{' '}
            <code className="text-slate-300">.sqlite3</code> files in your project directory, or
            click <span className="text-blue-400">Seed Demo</span> to create a sample database.
          </p>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-12">
          {/* Tables Sidebar */}
          <div className="min-h-0 overflow-y-auto border-b border-slate-800/80 bg-[#0d1119] p-3 md:col-span-3 md:border-b-0 md:border-r">
            <p className="mb-2 px-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Tables ({tables.length})
            </p>
            <div className="space-y-1">
              {tables.map((t) => {
                const active = selectedTable === t.name;
                return (
                  <div key={t.name} className="rounded-lg">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTable(t.name);
                        setSql(`SELECT * FROM "${t.name}" LIMIT 50;`);
                      }}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition ${
                        active
                          ? 'bg-blue-500/15 text-blue-300'
                          : 'text-slate-300 hover:bg-slate-800/50'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 truncate font-mono font-medium">
                        <Table2 className="h-3.5 w-3.5 shrink-0" />
                        {t.name}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">{t.rowCount}</span>
                    </button>
                    {active && (
                      <div className="mt-1 space-y-0.5 pl-6 pr-2 pb-1">
                        {t.columns.map((col) => (
                          <div
                            key={col.name}
                            className="flex items-center justify-between text-[11px] text-slate-400"
                          >
                            <span className="truncate font-mono">
                              {col.pk ? '🔑 ' : ''}
                              {col.name}
                            </span>
                            <span className="font-mono text-[10px] text-slate-500">{col.type}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Data / Query Pane */}
          <div className="flex min-h-0 flex-col md:col-span-9">
            {mode === 'sql' && (
              <div className="border-b border-slate-800/80 bg-[#0f131c]/60 p-3">
                <div className="flex items-start gap-2">
                  <textarea
                    rows={3}
                    value={sql}
                    onChange={(e) => setSql(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault();
                        void runSql();
                      }
                    }}
                    placeholder="SELECT * FROM users LIMIT 50;"
                    className="flex-1 rounded-lg border border-slate-800 bg-[#0b0e14] p-2.5 font-mono text-xs text-slate-200 outline-none focus:border-blue-500/60"
                  />
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void runSql()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Run
                  </button>
                </div>
                <p className="mt-1.5 text-[11px] text-slate-500">
                  Strictly read-only (<code className="text-slate-400">PRAGMA query_only = ON</code>) · Press{' '}
                  <kbd className="rounded bg-slate-800 px-1 py-0.5 text-[10px]">Cmd/Ctrl+Enter</kbd> to run
                </p>
              </div>
            )}

            {error && (
              <div className="m-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 font-mono text-xs text-rose-300">
                {error}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-auto p-3">
              {result ? (
                <div>
                  <div className="mb-2 flex items-center justify-between text-xs text-slate-400">
                    <span>
                      {result.rowCount} row{result.rowCount === 1 ? '' : 's'}
                      {result.truncated ? ' (truncated)' : ''}
                    </span>
                    <span className="font-mono text-slate-500">{result.durationMs}ms</span>
                  </div>

                  {result.columns.length === 0 ? (
                    <p className="text-xs text-slate-500">Query returned no columns.</p>
                  ) : (
                    <div className="overflow-auto rounded-lg border border-slate-800">
                      <table className="w-full text-left font-mono text-xs">
                        <thead className="border-b border-slate-800 bg-[#111622] text-slate-300">
                          <tr>
                            {result.columns.map((col) => (
                              <th key={col} className="whitespace-nowrap px-3 py-2 font-semibold">
                                {col}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70 bg-[#0b0e14]">
                          {result.rows.map((row, idx) => (
                            <tr key={idx} className="hover:bg-slate-900/50">
                              {result.columns.map((col) => {
                                const val = row[col];
                                return (
                                  <td
                                    key={col}
                                    className="max-w-xs truncate whitespace-nowrap px-3 py-2 text-slate-200"
                                    title={val === null ? 'NULL' : String(val)}
                                  >
                                    {val === null ? (
                                      <span className="italic text-slate-600">NULL</span>
                                    ) : typeof val === 'object' ? (
                                      JSON.stringify(val)
                                    ) : (
                                      String(val)
                                    )}
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-slate-500">Select a table or run a read-only query.</p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
