import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Play,
  Search,
  Send,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
  Trash2,
  Webhook,
} from 'lucide-react';
import type { WebhookChannelConfig, WebhookRecord, WebhookReplayRecord } from '../types.js';
import { copyText, formatRelativeTime, formatTime } from '../utils.js';

interface WebhooksViewProps {
  webhooks: WebhookRecord[];
  httpPort: number;
  defaultReplayTarget: string;
  onReplay: (webhookId: string, targetUrl: string) => Promise<WebhookReplayRecord>;
  onClear: () => Promise<void>;
}

type WebhookTab = 'payload' | 'headers' | 'query' | 'replays';

const METHOD_COLORS: Record<string, string> = {
  POST: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  GET: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
  PUT: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  PATCH: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
  DELETE: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
};

function buildCurlCommand(hook: WebhookRecord, httpPort: number): string {
  const url = `http://127.0.0.1:${httpPort}${hook.path}`;
  const headers = Object.entries(hook.headers)
    .filter(([k]) => !['host', 'content-length', 'connection'].includes(k.toLowerCase()))
    .slice(0, 8)
    .map(([k, v]) => `-H '${k}: ${v.replace(/'/g, "\\'")}'`)
    .join(' \\\n  ');
  const data = hook.body ? ` \\\n  -d '${hook.body.replace(/'/g, "\\'")}'` : '';
  return `curl -X ${hook.method} '${url}'${headers ? ` \\\n  ${headers}` : ''}${data}`;
}

export function WebhooksView({
  webhooks,
  httpPort,
  defaultReplayTarget,
  onReplay,
  onClear,
}: WebhooksViewProps) {
  const [search, setSearch] = useState('');
  const [channelFilter, setChannelFilter] = useState<string>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<WebhookTab>('payload');
  const [targetUrl, setTargetUrl] = useState<string>(() => {
    return localStorage.getItem('devdock:replayTarget') || defaultReplayTarget;
  });
  const [replaying, setReplaying] = useState(false);
  const [replayError, setReplayError] = useState<string | null>(null);
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [showChannelSettings, setShowChannelSettings] = useState(false);
  const [channelConfig, setChannelConfig] = useState<WebhookChannelConfig | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [savedConfig, setSavedConfig] = useState(false);

  useEffect(() => {
    localStorage.setItem('devdock:replayTarget', targetUrl);
  }, [targetUrl]);

  const channels = useMemo(() => {
    const set = new Set(webhooks.map((w) => w.channel));
    return ['all', ...Array.from(set).sort()];
  }, [webhooks]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return webhooks.filter((w) => {
      if (channelFilter !== 'all' && w.channel !== channelFilter) return false;
      if (!q) return true;
      return (
        w.channel.toLowerCase().includes(q) ||
        w.path.toLowerCase().includes(q) ||
        w.body.toLowerCase().includes(q) ||
        w.method.toLowerCase().includes(q)
      );
    });
  }, [webhooks, channelFilter, search]);

  const selected = useMemo(
    () => filtered.find((w) => w.id === selectedId) ?? filtered[0] ?? null,
    [filtered, selectedId],
  );

  useEffect(() => {
    if (!selected || !showChannelSettings) return;
    let active = true;
    void fetch(`/api/webhooks/channels/${encodeURIComponent(selected.channel)}`)
      .then((res) => res.json())
      .then((data: { config?: WebhookChannelConfig }) => {
        if (active && data.config) {
          setChannelConfig(data.config);
        }
      });
    return () => {
      active = false;
    };
  }, [selected?.channel, showChannelSettings]);

  const handleSaveChannelConfig = async () => {
    if (!channelConfig) return;
    setSavingConfig(true);
    setSavedConfig(false);
    try {
      const res = await fetch(`/api/webhooks/channels/${encodeURIComponent(channelConfig.channel)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          secret: channelConfig.secret || null,
          responseStatus: Number(channelConfig.responseStatus) || 200,
          responseBody: channelConfig.responseBody || null,
          delayMs: Number(channelConfig.delayMs) || 0,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { config: WebhookChannelConfig };
        setChannelConfig(data.config);
        setSavedConfig(true);
        setTimeout(() => setSavedConfig(false), 1500);
      }
    } finally {
      setSavingConfig(false);
    }
  };

  const handleReplay = async () => {
    if (!selected || !targetUrl.trim()) return;
    setReplaying(true);
    setReplayError(null);
    try {
      await onReplay(selected.id, targetUrl.trim());
      setTab('replays');
    } catch (err) {
      setReplayError(err instanceof Error ? err.message : String(err));
    } finally {
      setReplaying(false);
    }
  };

  const handleSendSample = async () => {
    await fetch('/hooks/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Test-Event': 'ping' },
      body: JSON.stringify({ event: 'devdock.ping', timestamp: new Date().toISOString() }),
    });
  };

  const handleCopyCurl = async () => {
    if (!selected) return;
    if (await copyText(buildCurlCommand(selected, httpPort))) {
      setCopiedCurl(true);
      setTimeout(() => setCopiedCurl(false), 1500);
    }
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
              placeholder="Search webhooks, channels, JSON..."
              className="w-full rounded-lg border border-slate-800 bg-[#0b0e14] py-1.5 pl-9 pr-3 text-sm text-slate-200 placeholder-slate-500 outline-none focus:border-blue-500/60"
            />
          </div>
          <div className="flex items-center gap-1 overflow-x-auto">
            {channels.map((ch) => (
              <button
                key={ch}
                type="button"
                onClick={() => setChannelFilter(ch)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  channelFilter === ch
                    ? 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                    : 'border border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200'
                }`}
              >
                {ch === 'all' ? 'All Channels' : `/${ch}`}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSendSample()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-blue-500/40 hover:text-blue-300"
          >
            <Send className="h-3.5 w-3.5" />
            Test Hook
          </button>
          <button
            type="button"
            onClick={() => void onClear()}
            disabled={webhooks.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear
          </button>
        </div>
      </div>

      {/* Main Split Pane */}
      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-12">
        {/* Webhook List */}
        <div className="min-h-0 overflow-y-auto border-b border-slate-800/80 md:col-span-4 md:border-b-0 md:border-r">
          {filtered.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center p-6 text-center">
              <Webhook className="mb-3 h-10 w-10 text-slate-600" />
              <p className="text-sm font-medium text-slate-300">No webhooks captured yet</p>
              <p className="mt-1 max-w-xs text-xs text-slate-500">
                Send any HTTP request to{' '}
                <code className="text-slate-300">http://127.0.0.1:{httpPort}/hooks/stripe</code> or
                click <span className="text-blue-400">Test Hook</span>.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-800/60">
              {filtered.map((hook) => {
                const isActive = selected?.id === hook.id;
                const latestReplay = hook.replays[0];
                const methodCls =
                  METHOD_COLORS[hook.method] ?? 'bg-slate-800 text-slate-300 border-slate-700';

                return (
                  <button
                    key={hook.id}
                    type="button"
                    onClick={() => setSelectedId(hook.id)}
                    className={`w-full px-4 py-3 text-left transition ${
                      isActive ? 'bg-blue-500/10 border-l-2 border-l-blue-500' : 'hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${methodCls}`}
                        >
                          {hook.method}
                        </span>
                        <span className="truncate font-mono text-xs font-medium text-slate-100">
                          {hook.path}
                        </span>
                      </div>
                      <span className="shrink-0 text-[11px] text-slate-500">
                        {formatRelativeTime(hook.createdAt)}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-slate-400">
                      <span className="truncate font-mono text-slate-500">
                        {hook.jsonBody && typeof hook.jsonBody === 'object' && 'type' in hook.jsonBody
                          ? String((hook.jsonBody as { type: unknown }).type)
                          : hook.contentType}
                      </span>
                      {latestReplay && (
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                            latestReplay.status && latestReplay.status < 400
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-rose-500/15 text-rose-300'
                          }`}
                        >
                          {latestReplay.status ?? 'ERR'} · {latestReplay.durationMs}ms
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Webhook Inspector */}
        <div className="flex min-h-0 flex-col md:col-span-8">
          {!selected ? (
            <div className="flex h-full items-center justify-center text-sm text-slate-500">
              Select a webhook to inspect or replay
            </div>
          ) : (
            <>
              <div className="border-b border-slate-800/80 bg-[#0f131c]/60 px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded border px-2 py-0.5 font-mono text-xs font-semibold ${
                        METHOD_COLORS[selected.method] ?? 'bg-slate-800 text-slate-300 border-slate-700'
                      }`}
                    >
                      {selected.method}
                    </span>
                    <span className="font-mono text-sm font-semibold text-slate-100">
                      {selected.path}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-slate-500">
                      {formatTime(selected.createdAt)} · {selected.sourceIp}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowChannelSettings((prev) => !prev)}
                      className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs transition ${
                        showChannelSettings
                          ? 'border-blue-500/40 bg-blue-500/15 text-blue-300'
                          : 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                      }`}
                    >
                      <Settings2 className="h-3 w-3" />
                      Channel Rules
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyCurl()}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                    >
                      {copiedCurl ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      Copy cURL
                    </button>
                  </div>
                </div>

                {/* Signature Status Banner */}
                {selected.signature && selected.signature.provider !== 'unknown' && (
                  <div
                    className={`mt-2.5 flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs ${
                      selected.signature.verified === true
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                        : selected.signature.verified === false
                          ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                          : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                    }`}
                  >
                    {selected.signature.verified === true ? (
                      <ShieldCheck className="h-4 w-4 shrink-0" />
                    ) : selected.signature.verified === false ? (
                      <ShieldAlert className="h-4 w-4 shrink-0" />
                    ) : (
                      <ShieldQuestion className="h-4 w-4 shrink-0" />
                    )}
                    <span className="font-mono uppercase text-[11px] font-semibold">
                      {selected.signature.provider}
                    </span>
                    <span>{selected.signature.reason}</span>
                  </div>
                )}

                {/* Channel Secret & Mock Response Drawer */}
                {showChannelSettings && channelConfig && (
                  <div className="mt-3 rounded-lg border border-slate-800 bg-[#0b0e14] p-3">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="font-mono text-xs font-semibold text-slate-200">
                        Channel /{channelConfig.channel} Rules
                      </span>
                      <button
                        type="button"
                        disabled={savingConfig}
                        onClick={() => void handleSaveChannelConfig()}
                        className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                      >
                        {savedConfig ? 'Saved' : savingConfig ? 'Saving...' : 'Save Rules'}
                      </button>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-[11px] text-slate-400">
                          Signing Secret (Stripe/GitHub/Shopify/Svix)
                        </label>
                        <input
                          type="text"
                          value={channelConfig.secret ?? ''}
                          onChange={(e) =>
                            setChannelConfig({ ...channelConfig, secret: e.target.value })
                          }
                          placeholder="whsec_..."
                          className="w-full rounded border border-slate-800 bg-[#111622] px-2.5 py-1 font-mono text-xs text-slate-200 outline-none focus:border-blue-500/60"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-slate-400">
                          Mock HTTP Status
                        </label>
                        <input
                          type="number"
                          min={100}
                          max={599}
                          value={channelConfig.responseStatus}
                          onChange={(e) =>
                            setChannelConfig({
                              ...channelConfig,
                              responseStatus: Number(e.target.value),
                            })
                          }
                          className="w-full rounded border border-slate-800 bg-[#111622] px-2.5 py-1 font-mono text-xs text-slate-200 outline-none focus:border-blue-500/60"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-slate-400">
                          Artificial Delay (ms)
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={30000}
                          value={channelConfig.delayMs}
                          onChange={(e) =>
                            setChannelConfig({
                              ...channelConfig,
                              delayMs: Number(e.target.value),
                            })
                          }
                          className="w-full rounded border border-slate-800 bg-[#111622] px-2.5 py-1 font-mono text-xs text-slate-200 outline-none focus:border-blue-500/60"
                        />
                      </div>
                    </div>
                    <div className="mt-2">
                      <label className="mb-1 block text-[11px] text-slate-400">
                        Custom Response Body (optional JSON or text)
                      </label>
                      <input
                        type="text"
                        value={channelConfig.responseBody ?? ''}
                        onChange={(e) =>
                          setChannelConfig({ ...channelConfig, responseBody: e.target.value })
                        }
                        placeholder='{"error": "rate_limited"}'
                        className="w-full rounded border border-slate-800 bg-[#111622] px-2.5 py-1 font-mono text-xs text-slate-200 outline-none focus:border-blue-500/60"
                      />
                    </div>
                  </div>
                )}

                {/* 1-Click Replay Bar */}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <input
                    type="url"
                    value={targetUrl}
                    onChange={(e) => setTargetUrl(e.target.value)}
                    placeholder="http://localhost:3000/api/webhooks"
                    className="min-w-[260px] flex-1 rounded-lg border border-slate-800 bg-[#0b0e14] px-3 py-1.5 font-mono text-xs text-slate-200 outline-none focus:border-blue-500/60"
                  />
                  <button
                    type="button"
                    disabled={replaying || !targetUrl.trim()}
                    onClick={() => void handleReplay()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-500 disabled:opacity-50"
                  >
                    <Play className="h-3.5 w-3.5" />
                    {replaying ? 'Replaying...' : '1-Click Replay'}
                  </button>
                </div>
                {replayError && (
                  <p className="mt-2 text-xs text-rose-400">Replay error: {replayError}</p>
                )}

                {/* Sub-tabs */}
                <div className="mt-3 flex items-center gap-1">
                  {(
                    [
                      ['payload', 'Payload'],
                      ['headers', `Headers (${Object.keys(selected.headers).length})`],
                      ['query', `Query (${Object.keys(selected.query).length})`],
                      ['replays', `Replays (${selected.replays.length})`],
                    ] as Array<[WebhookTab, string]>
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setTab(key)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                        tab === key
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:bg-slate-800/50 hover:text-slate-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-auto p-4">
                {tab === 'payload' && (
                  <pre className="whitespace-pre-wrap break-words rounded-lg border border-slate-800 bg-[#0b0e14] p-4 font-mono text-xs leading-relaxed text-emerald-200/90">
                    {selected.jsonBody !== null
                      ? JSON.stringify(selected.jsonBody, null, 2)
                      : selected.body || '(Empty body)'}
                  </pre>
                )}

                {tab === 'headers' && (
                  <div className="overflow-hidden rounded-lg border border-slate-800">
                    <table className="w-full text-left text-xs">
                      <tbody className="divide-y divide-slate-800/80">
                        {Object.entries(selected.headers).map(([k, v]) => (
                          <tr key={k} className="bg-[#0b0e14]">
                            <td className="w-52 px-3 py-2 font-mono font-medium text-slate-400">{k}</td>
                            <td className="px-3 py-2 font-mono text-slate-200 break-all">{v}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {tab === 'query' && (
                  Object.keys(selected.query).length === 0 ? (
                    <p className="text-sm text-slate-500">No query parameters on this request.</p>
                  ) : (
                    <div className="overflow-hidden rounded-lg border border-slate-800">
                      <table className="w-full text-left text-xs">
                        <tbody className="divide-y divide-slate-800/80">
                          {Object.entries(selected.query).map(([k, v]) => (
                            <tr key={k} className="bg-[#0b0e14]">
                              <td className="w-48 px-3 py-2 font-mono font-medium text-slate-400">{k}</td>
                              <td className="px-3 py-2 font-mono text-slate-200 break-all">{v}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )
                )}

                {tab === 'replays' && (
                  selected.replays.length === 0 ? (
                    <p className="text-sm text-slate-500">
                      No replays yet. Enter your local endpoint URL above and click{' '}
                      <span className="text-blue-400">1-Click Replay</span>.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {selected.replays.map((r) => (
                        <div
                          key={r.id}
                          className="rounded-lg border border-slate-800 bg-[#0b0e14] p-4"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span
                                className={`rounded px-2 py-0.5 font-mono text-xs font-semibold ${
                                  r.status && r.status < 400
                                    ? 'bg-emerald-500/15 text-emerald-300'
                                    : 'bg-rose-500/15 text-rose-300'
                                }`}
                              >
                                {r.status ? `HTTP ${r.status}` : 'FAILED'}
                              </span>
                              <span className="font-mono text-xs text-slate-300">{r.targetUrl}</span>
                            </div>
                            <span className="font-mono text-xs text-slate-500">
                              {r.durationMs}ms · {formatTime(r.createdAt)}
                            </span>
                          </div>
                          {r.error && (
                            <p className="mt-2 font-mono text-xs text-rose-400">{r.error}</p>
                          )}
                          {r.responseBody !== null && (
                            <pre className="mt-3 max-h-56 overflow-auto rounded border border-slate-800 bg-[#0f131c] p-3 font-mono text-xs text-slate-300">
                              {r.responseBody || '(empty response)'}
                            </pre>
                          )}
                        </div>
                      ))}
                    </div>
                  )
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
