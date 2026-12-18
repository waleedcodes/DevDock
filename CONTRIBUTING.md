# Contributing to DevDock

Thanks for contributing to **DevDock**!

## Architecture Overview

- `src/server/` — Core backend services (Hono HTTP API, `node:sqlite` storage, `smtp-server`, webhook replay, log parser, read-only SQLite explorer, and MCP server)
- `src/cli/` — `commander` CLI entry point (`start`, `run`, `mcp`)
- `src/ui/` — React + Vite + Tailwind v4 dashboard compiled to `dist/ui`
- `src/tests/` — Integration tests using `node:test`

## Local Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

To develop the backend and UI concurrently:

```bash
# Terminal 1: API + SMTP + SSE server with demo data
npm run dev

# Terminal 2: Vite UI dev server with HMR (proxies /api, /hooks, /mcp to :4310)
npm run dev:ui
```

## Guidelines

1. Keep runtime dependencies lean and avoid native `node-gyp` modules so `npx devdock` installs cleanly everywhere.
2. Add or update integration tests in `src/tests/` for any new API endpoint, parser, or MCP tool.
3. Run `npm run typecheck && npm run build && npm test` before opening a PR.
