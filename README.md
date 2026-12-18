# DevDock

[![CI](https://github.com/waleedcodes/DevDock/actions/workflows/ci.yml/badge.svg)](https://github.com/waleedcodes/DevDock/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/devdock-mcp.svg)](https://www.npmjs.com/package/devdock-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22.5](https://img.shields.io/badge/node-%3E%3D22.5.0-brightgreen.svg)](https://nodejs.org/)

**Local Developer Cockpit for Emails, Webhooks, Server Logs, and SQLite/Postgres — with a built-in MCP Server for AI Coding Agents.**

One command (`npx devdock-mcp`) starts everything on `http://127.0.0.1:4310` with zero Docker containers, zero cloud accounts, and zero native build dependencies.

![DevDock Emails & OTP Extraction](./docs/emails-preview.png)

<details>
<summary>More screenshots: Webhook Catcher, Signature Verification & 1-Click Replay</summary>

![DevDock Webhooks & 1-Click Replay](./docs/webhooks-preview.png)

</details>

---

## Why DevDock?

When building full-stack apps locally (Next.js, Node, Python, Go, Laravel, etc.), you constantly juggle four signals:

1. **Transactional Emails** (`SMTP :1025`) — Catch magic links, OTPs, and invoices locally with automatic OTP & magic-link extraction, sandboxed HTML preview, headers, raw MIME, and attachment downloads.
2. **Webhooks** (`POST /hooks/:channel`) — Capture Stripe, GitHub, Clerk/Svix, or Shopify webhooks locally, verify HMAC signatures, configure custom mock responses (`429`/`500`/delays), copy cURL, and **1-Click Replay** to `localhost:3000` with response timing & status inspection.
3. **Server Logs** (`devdock run -- npm run dev` or `POST /api/logs`) — Stream stdout/stderr and structured JSON logs (`pino`, `winston`, etc.) in real time with level filtering and field expansion.
4. **Local SQLite & Postgres Explorer** — Auto-discovers `.db`, `.sqlite`, and `.sqlite3` files plus `DATABASE_URL` / `POSTGRES_URL` from `.env` (or `--pg`) to browse schemas/rows and run strictly read-only SQL.
5. **Built-in MCP Server** (`/mcp` Streamable HTTP & `devdock mcp` stdio) — Lets Cursor, Claude Code, Windsurf, and Antigravity query your caught emails, webhooks, logs, and local DB schema directly without manual copy-paste.

---

## Quick Start

Try DevDock immediately with realistic pre-seeded emails, webhooks, logs, and a sample SQLite database:

```bash
npx devdock-mcp --demo
```

Open **http://127.0.0.1:4310**.

---

## CLI Usage

### 1. Start the DevDock cockpit

```bash
npx devdock-mcp
```

Options:
- `-p, --port <number>` — Dashboard, webhook & MCP HTTP port (default: `4310`)
- `--smtp-port <number>` — Local SMTP server port (default: `1025`)
- `--host <host>` — Bind host (default: `127.0.0.1`)
- `-d, --dir <path>` — Workspace directory to scan for SQLite databases (default: `cwd`)
- `--replay-target <url>` — Default URL for 1-click webhook replay
- `--demo` — Seed realistic sample emails, webhooks, logs, and SQLite DB
- `--memory` — Use ephemeral in-memory storage instead of `.devdock/devdock.db`

### 2. Stream logs from your dev server

```bash
npx devdock-mcp run -- npm run dev
```

- If DevDock is not already running, `devdock run` starts it automatically.
- If DevDock is already running on `:4310`, `devdock run` streams logs straight into the running dashboard.
- Sets `SMTP_HOST=127.0.0.1`, `SMTP_PORT=1025`, and `DEVDOCK_URL=http://127.0.0.1:4310` on the child process.

### 3. Connect your AI Coding Assistant (MCP)

Auto-configure `.cursor/mcp.json`, `.mcp.json` (Claude Code), `.vscode/mcp.json`, and `.gitignore` in one command:

```bash
npx devdock-mcp init
```

#### Option A: Streamable HTTP (while DevDock is running)

```json
{
  "mcpServers": {
    "devdock": {
      "url": "http://127.0.0.1:4310/mcp"
    }
  }
}
```

#### Option B: Stdio Transport (works even when the UI is closed)

```json
{
  "mcpServers": {
    "devdock": {
      "command": "npx",
      "args": ["-y", "devdock-mcp", "mcp"]
    }
  }
}
```

#### Exposed MCP Tools

| Tool | Description |
| --- | --- |
| `devdock_status` | Overview counts & discovered SQLite files |
| `list_emails` / `get_email` | Inspect caught emails, OTP codes, and magic links |
| `list_webhooks` / `get_webhook` | Filter & inspect captured webhooks and replay history |
| `replay_webhook` | Replay a webhook to your local endpoint and inspect response |
| `query_logs` | Filter captured logs by severity, source, or keyword |
| `list_databases` / `describe_database` | Discover `.db`/`.sqlite` files and inspect table schemas |
| `query_database` | Run strictly read-only SQL queries against local SQLite |

---

## App `.env` Examples

```env
# Nodemailer / NextAuth / Django / Laravel
SMTP_HOST=127.0.0.1
SMTP_PORT=1025
SMTP_SECURE=false

# Webhook Catcher
STRIPE_WEBHOOK_URL=http://127.0.0.1:4310/hooks/stripe
GITHUB_WEBHOOK_URL=http://127.0.0.1:4310/hooks/github
```

---

## Development

Requires **Node.js >= 22.5.0** (uses built-in `node:sqlite`, zero native C++ compilation).

```bash
npm install
npm run build
npm test
```

## License

MIT — see [LICENSE](./LICENSE).
