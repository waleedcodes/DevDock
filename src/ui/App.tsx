import { useCallback, useEffect, useState } from 'react';
import {
  Cpu,
  Database,
  Mail,
  Sparkles,
  Terminal,
  Trash2,
  Webhook,
} from 'lucide-react';
import { DbExplorerView } from './components/DbExplorerView.js';
import { EmailsView } from './components/EmailsView.js';
import { LogsView } from './components/LogsView.js';
import { McpSetupView } from './components/McpSetupView.js';
import { WebhooksView } from './components/WebhooksView.js';
import type {
  DevDockConfigInfo,
  EmailRecord,
  LogRecord,
  WebhookRecord,
  WebhookReplayRecord,
} from './types.js';

type ActiveSection = 'emails' | 'webhooks' | 'logs' | 'db' | 'mcp';

export function App() {
  const [section, setSection] = useState<ActiveSection>('emails');
  const [connected, setConnected] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [emails, setEmails] = useState<EmailRecord[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookRecord[]>([]);
  const [logs, setLogs] = useState<LogRecord[]>([]);
  const [dbCount, setDbCount] = useState(0);
  const [config, setConfig] = useState<DevDockConfigInfo>({
    httpPort: 4310,
    smtpPort: 1025,
    workspaceDir: '.',
    defaultReplayTarget: 'http://localhost:3000/api/webhooks',
  });

  const loadInitialData = useCallback(async () => {
    const [cfgRes, emailRes, hookRes, logRes, dbRes] = await Promise.all([
      fetch('/api/config'),
      fetch('/api/emails?limit=200'),
      fetch('/api/webhooks?limit=200'),
      fetch('/api/logs?limit=400'),
      fetch('/api/db/files'),
    ]);

    if (cfgRes.ok) {
      setConfig((await cfgRes.json()) as DevDockConfigInfo);
    }
    if (emailRes.ok) {
      const data = (await emailRes.json()) as { emails: EmailRecord[] };
      setEmails(data.emails);
    }
    if (hookRes.ok) {
      const data = (await hookRes.json()) as { webhooks: WebhookRecord[] };
      setWebhooks(data.webhooks);
    }
    if (logRes.ok) {
      const data = (await logRes.json()) as { logs: LogRecord[] };
      setLogs(data.logs);
    }
    if (dbRes.ok) {
      const data = (await dbRes.json()) as { files: unknown[] };
      setDbCount(data.files.length);
    }
  }, []);

  useEffect(() => {
    void loadInitialData();
  }, [loadInitialData]);

  useEffect(() => {
    const es = new EventSource('/api/events');

    es.addEventListener('connected', () => setConnected(true));
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);

    es.addEventListener('email:new', (ev) => {
      const record = JSON.parse((ev as MessageEvent).data) as EmailRecord;
      setEmails((prev) => [record, ...prev.filter((e) => e.id !== record.id)].slice(0, 300));
    });

    es.addEventListener('email:clear', () => {
      setEmails([]);
    });

    es.addEventListener('webhook:new', (ev) => {
      const record = JSON.parse((ev as MessageEvent).data) as WebhookRecord;
      setWebhooks((prev) => [record, ...prev.filter((w) => w.id !== record.id)].slice(0, 500));
    });

    es.addEventListener('webhook:replayed', (ev) => {
      const replay = JSON.parse((ev as MessageEvent).data) as WebhookReplayRecord;
      setWebhooks((prev) =>
        prev.map((w) =>
          w.id === replay.webhookId ? { ...w, replays: [replay, ...w.replays] } : w,
        ),
      );
    });

    es.addEventListener('webhook:clear', () => {
      setWebhooks([]);
    });

    es.addEventListener('log:new', (ev) => {
      const record = JSON.parse((ev as MessageEvent).data) as LogRecord;
      setLogs((prev) => [record, ...prev.filter((l) => l.id !== record.id)].slice(0, 1000));
    });

    es.addEventListener('log:clear', () => {
      setLogs([]);
    });

    return () => {
      es.close();
    };
  }, []);

  const handleSeedDemo = async () => {
    setSeeding(true);
    try {
      await fetch('/api/demo/seed', { method: 'POST' });
      const dbRes = await fetch('/api/db/files');
      if (dbRes.ok) {
        const data = (await dbRes.json()) as { files: unknown[] };
        setDbCount(data.files.length);
      }
    } finally {
      setSeeding(false);
    }
  };

  const handleClearAll = async () => {
    await fetch('/api/clear-all', { method: 'DELETE' });
  };

  const handleReplay = async (webhookId: string, targetUrl: string): Promise<WebhookReplayRecord> => {
    const res = await fetch(`/api/webhooks/${webhookId}/replay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetUrl }),
    });
    const data = (await res.json()) as { replay?: WebhookReplayRecord; error?: string };
    if (!res.ok || !data.replay) {
      throw new Error(data.error ?? 'Replay failed');
    }
    return data.replay;
  };

  const errorLogCount = logs.filter((l) => l.level === 'error').length;

  const navItems: Array<{
    id: ActiveSection;
    label: string;
    icon: typeof Mail;
    badge?: number;
    alert?: boolean;
  }> = [
    { id: 'emails', label: 'Emails', icon: Mail, badge: emails.length },
    { id: 'webhooks', label: 'Webhooks', icon: Webhook, badge: webhooks.length },
    {
      id: 'logs',
      label: 'Logs',
      icon: Terminal,
      badge: logs.length,
      alert: errorLogCount > 0,
    },
    { id: 'db', label: 'DB Explorer', icon: Database, badge: dbCount },
    { id: 'mcp', label: 'MCP & Setup', icon: Cpu },
  ];

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#0b0e14] text-slate-100">
      {/* Top Bar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-[#0d111a] px-4 py-2.5">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 font-mono text-sm font-bold text-white shadow-sm shadow-blue-500/20">
            DD
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-bold tracking-tight text-slate-100">DevDock</h1>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                  connected
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    connected ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
                  }`}
                />
                {connected ? 'LIVE' : 'CONNECTING'}
              </span>
            </div>
            <p className="hidden font-mono text-[11px] text-slate-500 sm:block">
              SMTP :{config.smtpPort} · Hooks :{config.httpPort}/hooks/:channel · MCP /mcp
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={seeding}
            onClick={() => void handleSeedDemo()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-1.5 text-xs font-medium text-blue-300 transition hover:bg-blue-500/20 disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {seeding ? 'Seeding...' : 'Seed Demo'}
          </button>
          <button
            type="button"
            onClick={() => void handleClearAll()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:text-rose-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear All
          </button>
        </div>
      </header>

      {/* Main Layout */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* Sidebar Navigation */}
        <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-800/80 bg-[#0d111a] p-2 md:w-52 md:flex-col md:border-b-0 md:border-r md:p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`flex shrink-0 items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs font-medium transition ${
                  active
                    ? 'bg-blue-600/15 text-blue-300 border border-blue-500/25'
                    : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 border border-transparent'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0" />
                  {item.label}
                </span>
                {item.badge !== undefined && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] ${
                      item.alert
                        ? 'bg-rose-500/20 text-rose-300'
                        : active
                          ? 'bg-blue-500/20 text-blue-200'
                          : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Active Panel */}
        <main className="min-h-0 flex-1 overflow-hidden">
          {section === 'emails' && (
            <EmailsView
              emails={emails}
              smtpPort={config.smtpPort}
              onClear={async () => {
                await fetch('/api/emails', { method: 'DELETE' });
              }}
            />
          )}
          {section === 'webhooks' && (
            <WebhooksView
              webhooks={webhooks}
              httpPort={config.httpPort}
              defaultReplayTarget={config.defaultReplayTarget}
              onReplay={handleReplay}
              onClear={async () => {
                await fetch('/api/webhooks', { method: 'DELETE' });
              }}
            />
          )}
          {section === 'logs' && (
            <LogsView
              logs={logs}
              onClear={async () => {
                await fetch('/api/logs', { method: 'DELETE' });
              }}
            />
          )}
          {section === 'db' && <DbExplorerView onDbCountChange={setDbCount} />}
          {section === 'mcp' && <McpSetupView config={config} />}
        </main>
      </div>
    </div>
  );
}
