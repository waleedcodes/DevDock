import { useState } from 'react';
import { Check, Copy, Cpu, Terminal } from 'lucide-react';
import type { DevDockConfigInfo } from '../types.js';
import { copyText } from '../utils.js';

interface McpSetupViewProps {
  config: DevDockConfigInfo;
}

const MCP_TOOLS = [
  ['devdock_status', 'Counts of emails, webhooks, logs, and discovered SQLite DBs'],
  ['list_emails', 'List caught emails with extracted OTP codes & magic links'],
  ['get_email', 'Read full email text, HTML, headers, and attachment metadata'],
  ['list_webhooks', 'Filter captured webhooks by channel, method, or payload text'],
  ['get_webhook', 'Inspect full webhook headers, query params, body, and replay history'],
  ['replay_webhook', 'Replay a captured webhook to localhost and inspect response'],
  ['query_logs', 'Search captured stdout/stderr/JSON logs by level or keyword'],
  ['list_databases', 'List auto-discovered local .db / .sqlite files'],
  ['describe_database', 'Inspect tables, row counts, and column types'],
  ['query_database', 'Run strictly read-only SQL queries against local SQLite'],
] as const;

function CodeBlock({
  id,
  title,
  code,
  copiedId,
  onCopy,
}: {
  id: string;
  title: string;
  code: string;
  copiedId: string | null;
  onCopy: (id: string, text: string) => void;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-slate-800 bg-[#0b0e14]">
      <div className="flex items-center justify-between border-b border-slate-800 bg-[#111622] px-4 py-2">
        <span className="text-xs font-medium text-slate-300">{title}</span>
        <button
          type="button"
          onClick={() => onCopy(id, code)}
          className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
        >
          {copiedId === id ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              Copied
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              Copy
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-slate-200">
        {code}
      </pre>
    </div>
  );
}

export function McpSetupView({ config }: McpSetupViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = async (id: string, text: string) => {
    if (await copyText(text)) {
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    }
  };

  const httpMcpJson = JSON.stringify(
    {
      mcpServers: {
        devdock: {
          url: `http://127.0.0.1:${config.httpPort}/mcp`,
        },
      },
    },
    null,
    2,
  );

  const stdioMcpJson = JSON.stringify(
    {
      mcpServers: {
        devdock: {
          command: 'npx',
          args: ['-y', '@waleedcodes/devdock', 'mcp', '--dir', config.workspaceDir],
        },
      },
    },
    null,
    2,
  );

  const envSnippet = `# Local SMTP (Nodemailer, NextAuth, Resend/SMTP adapter, Django, Laravel)
SMTP_HOST=127.0.0.1
SMTP_PORT=${config.smtpPort}
SMTP_SECURE=false

# Local Webhook Catcher URLs
STRIPE_WEBHOOK_URL=http://127.0.0.1:${config.httpPort}/hooks/stripe
GITHUB_WEBHOOK_URL=http://127.0.0.1:${config.httpPort}/hooks/github

# Stream app logs directly into DevDock
# npx @waleedcodes/devdock run -- npm run dev`;

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="mx-auto max-w-4xl space-y-6">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-100">
            <Cpu className="h-5 w-5 text-blue-400" />
            Connect Your AI Coding Agent via MCP
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Expose your caught emails, webhooks, server logs, and SQLite/Postgres schema directly to
            Cursor, Claude Code, Windsurf, or Antigravity—run{' '}
            <code className="rounded bg-slate-800 px-1.5 py-0.5 text-xs text-blue-300">
              npx @waleedcodes/devdock init
            </code>{' '}
            to configure MCP files automatically.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <CodeBlock
            id="http-mcp"
            title="Streamable HTTP (Cursor / Windsurf / Antigravity)"
            code={httpMcpJson}
            copiedId={copiedId}
            onCopy={(id, t) => void handleCopy(id, t)}
          />
          <CodeBlock
            id="stdio-mcp"
            title="Stdio Transport (Claude Code / Local CLI)"
            code={stdioMcpJson}
            copiedId={copiedId}
            onCopy={(id, t) => void handleCopy(id, t)}
          />
        </div>

        <CodeBlock
          id="env-snippet"
          title="App Integration (.env & CLI)"
          code={envSnippet}
          copiedId={copiedId}
          onCopy={(id, t) => void handleCopy(id, t)}
        />

        <div className="rounded-xl border border-slate-800 bg-[#0b0e14] p-5">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-200">
            <Terminal className="h-4 w-4 text-emerald-400" />
            Exposed MCP Tools ({MCP_TOOLS.length})
          </h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {MCP_TOOLS.map(([name, desc]) => (
              <div
                key={name}
                className="rounded-lg border border-slate-800/80 bg-[#111622] px-3 py-2.5"
              >
                <p className="font-mono text-xs font-semibold text-blue-300">{name}</p>
                <p className="mt-0.5 text-xs text-slate-400">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
