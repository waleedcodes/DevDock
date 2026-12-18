import { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Link2,
  Mail,
  Paperclip,
  Search,
  Trash2,
} from 'lucide-react';
import type { EmailRecord } from '../types.js';
import { copyText, formatBytes, formatRelativeTime, formatTime } from '../utils.js';

interface EmailsViewProps {
  emails: EmailRecord[];
  smtpPort: number;
  onClear: () => Promise<void>;
}

type EmailTab = 'html' | 'text' | 'headers' | 'raw' | 'attachments';

export function EmailsView({ emails, smtpPort, onClear }: EmailsViewProps) {
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<EmailTab>('html');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return emails;
    return emails.filter(
      (e) =>
        e.subject.toLowerCase().includes(q) ||
        e.from.toLowerCase().includes(q) ||
        e.to.some((t) => t.toLowerCase().includes(q)) ||
        (e.text ?? '').toLowerCase().includes(q),
    );
  }, [emails, search]);

  const selected = useMemo(
    () => filtered.find((e) => e.id === selectedId) ?? filtered[0] ?? null,
    [filtered, selectedId],
  );

  const handleCopy = async (key: string, value: string) => {
    if (await copyText(value)) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-3 border-b border-slate-800/80 bg-[#0f131c] px-4 py-2.5">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter emails by subject, sender, recipient..."
            className="w-full rounded-lg border border-slate-800 bg-[#0b0e14] py-1.5 pl-9 pr-3 text-sm text-slate-200 placeholder-slate-500 outline-none focus:border-blue-500/60"
          />
        </div>
        <div className="flex items-center gap-2">
          <span className="hidden rounded-md border border-slate-800 bg-slate-900/70 px-2.5 py-1 font-mono text-xs text-slate-400 sm:inline-block">
            SMTP 127.0.0.1:{smtpPort}
          </span>
          <button
            type="button"
            onClick={() => void onClear()}
            disabled={emails.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear
          </button>
        </div>
      </div>

      {/* Main Split Pane */}
      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-12">
        {/* Email List */}
        <div className="min-h-0 overflow-y-auto border-b border-slate-800/80 md:col-span-4 md:border-b-0 md:border-r">
          {filtered.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center p-6 text-center">
              <Mail className="mb-3 h-10 w-10 text-slate-600" />
              <p className="text-sm font-medium text-slate-300">No emails captured yet</p>
              <p className="mt-1 max-w-xs text-xs text-slate-500">
                Point your app&apos;s <code className="text-slate-300">SMTP_HOST=127.0.0.1</code> and{' '}
                <code className="text-slate-300">SMTP_PORT={smtpPort}</code>, or click{' '}
                <span className="text-blue-400">Seed Demo</span> in the header.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-800/60">
              {filtered.map((email) => {
                const isActive = selected?.id === email.id;
                return (
                  <button
                    key={email.id}
                    type="button"
                    onClick={() => setSelectedId(email.id)}
                    className={`w-full px-4 py-3 text-left transition ${
                      isActive ? 'bg-blue-500/10 border-l-2 border-l-blue-500' : 'hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="truncate text-sm font-medium text-slate-100">
                        {email.subject || '(no subject)'}
                      </span>
                      <span className="shrink-0 text-[11px] text-slate-500">
                        {formatRelativeTime(email.createdAt)}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-400">
                      <span className="truncate">{email.to.join(', ') || email.from}</span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {email.extracted.otps.length > 0 && (
                          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                            OTP
                          </span>
                        )}
                        {email.attachments.length > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-[11px] text-slate-400">
                            <Paperclip className="h-3 w-3" />
                            {email.attachments.length}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Email Inspector */}
        <div className="flex min-h-0 flex-col md:col-span-8">
          {!selected ? (
            <div className="flex h-full items-center justify-center text-sm text-slate-500">
              Select an email to inspect
            </div>
          ) : (
            <>
              {/* Metadata Header */}
              <div className="border-b border-slate-800/80 bg-[#0f131c]/60 px-5 py-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h2 className="text-base font-semibold text-slate-100">{selected.subject}</h2>
                  <span className="font-mono text-xs text-slate-500">
                    {formatTime(selected.createdAt)} · {formatBytes(selected.sizeBytes)}
                  </span>
                </div>
                <div className="mt-2 grid gap-1 text-xs text-slate-400 sm:grid-cols-2">
                  <div>
                    <span className="text-slate-500">From:</span>{' '}
                    <span className="text-slate-200">{selected.from}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">To:</span>{' '}
                    <span className="text-slate-200">{selected.to.join(', ')}</span>
                  </div>
                </div>

                {/* Smart Extracted OTPs & Magic Links */}
                {(selected.extracted.otps.length > 0 || selected.extracted.links.length > 0) && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-2.5">
                    {selected.extracted.otps.map((otp) => (
                      <button
                        key={otp}
                        type="button"
                        onClick={() => void handleCopy(`otp-${otp}`, otp)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-1 font-mono text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/25"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        Code: {otp}
                        {copiedKey === `otp-${otp}` ? (
                          <Check className="h-3 w-3" />
                        ) : (
                          <Copy className="h-3 w-3 opacity-70" />
                        )}
                      </button>
                    ))}
                    {selected.extracted.links.slice(0, 2).map((link, idx) => (
                      <div
                        key={link}
                        className="inline-flex max-w-full items-center gap-1 rounded-md border border-blue-500/30 bg-blue-500/10 px-2.5 py-1 text-xs text-blue-300"
                      >
                        <Link2 className="h-3.5 w-3.5 shrink-0" />
                        <span className="max-w-[260px] truncate font-mono">{link}</span>
                        <button
                          type="button"
                          onClick={() => void handleCopy(`link-${idx}`, link)}
                          className="ml-1 rounded p-0.5 hover:bg-blue-500/20"
                          title="Copy link"
                        >
                          {copiedKey === `link-${idx}` ? (
                            <Check className="h-3 w-3" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                        </button>
                        <a
                          href={link}
                          target="_blank"
                          rel="noreferrer"
                          className="rounded p-0.5 hover:bg-blue-500/20"
                          title="Open link"
                        >
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    ))}
                  </div>
                )}

                {/* Sub-tabs */}
                <div className="mt-3 flex items-center gap-1">
                  {(
                    [
                      ['html', 'HTML'],
                      ['text', 'Plain Text'],
                      ['headers', `Headers (${Object.keys(selected.headers).length})`],
                      ['attachments', `Attachments (${selected.attachments.length})`],
                      ['raw', 'Raw MIME'],
                    ] as Array<[EmailTab, string]>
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

              {/* Tab Content */}
              <div className="min-h-0 flex-1 overflow-auto p-4">
                {tab === 'html' && (
                  selected.html ? (
                    <iframe
                      title="Email HTML Preview"
                      sandbox=""
                      srcDoc={selected.html}
                      className="h-full min-h-[380px] w-full rounded-lg border border-slate-800 bg-white"
                    />
                  ) : (
                    <pre className="whitespace-pre-wrap font-mono text-xs text-slate-300">
                      {selected.text ?? '(No HTML or text body)'}
                    </pre>
                  )
                )}

                {tab === 'text' && (
                  <pre className="whitespace-pre-wrap rounded-lg border border-slate-800 bg-[#0b0e14] p-4 font-mono text-xs leading-relaxed text-slate-200">
                    {selected.text ?? '(No plain text body)'}
                  </pre>
                )}

                {tab === 'headers' && (
                  <div className="overflow-hidden rounded-lg border border-slate-800">
                    <table className="w-full text-left text-xs">
                      <tbody className="divide-y divide-slate-800/80">
                        {Object.entries(selected.headers).map(([k, v]) => (
                          <tr key={k} className="bg-[#0b0e14]">
                            <td className="w-48 px-3 py-2 font-mono font-medium text-slate-400">{k}</td>
                            <td className="px-3 py-2 font-mono text-slate-200 break-all">{v}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {tab === 'attachments' && (
                  selected.attachments.length === 0 ? (
                    <p className="text-sm text-slate-500">No attachments in this email.</p>
                  ) : (
                    <div className="space-y-2">
                      {selected.attachments.map((att) => (
                        <div
                          key={att.id}
                          className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#0b0e14] px-4 py-3"
                        >
                          <div>
                            <p className="text-sm font-medium text-slate-200">{att.filename}</p>
                            <p className="font-mono text-xs text-slate-500">
                              {att.contentType} · {formatBytes(att.size)}
                            </p>
                          </div>
                          <a
                            href={`/api/emails/${selected.id}/attachments/${att.id}`}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                          >
                            <Download className="h-3.5 w-3.5" />
                            Download
                          </a>
                        </div>
                      ))}
                    </div>
                  )
                )}

                {tab === 'raw' && (
                  <pre className="whitespace-pre-wrap break-all rounded-lg border border-slate-800 bg-[#0b0e14] p-4 font-mono text-xs text-slate-300">
                    {selected.raw}
                  </pre>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
