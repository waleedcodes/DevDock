#!/usr/bin/env node
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { Command } from 'commander';
import { runDevDockInit, type InitClient, type InitTransport } from './init.js';
import { DbExplorerService } from '../server/db-explorer.js';
import { DevDockEventBus } from '../server/events.js';
import { startStdioMcpServer } from '../server/mcp.js';
import { startDevDock, type DevDockRuntime } from '../server/runtime.js';
import { DevDockStorage } from '../server/storage.js';
import type { LogLevel } from '../server/types.js';
import { WebhookService } from '../server/webhooks.js';

function printBanner(httpPort: number, smtpPort: number, host: string, demo: boolean): void {
  const baseUrl = `http://${host}:${httpPort}`;
  const lines = [
    '',
    '  ┌──────────────────────────────────────────────────────────────┐',
    '  │  DevDock v0.1.0 — Local Developer Cockpit                    │',
    '  ├──────────────────────────────────────────────────────────────┤',
    `  │  Dashboard : ${baseUrl.padEnd(47)}│`,
    `  │  SMTP      : ${`${host}:${smtpPort}`.padEnd(47)}│`,
    `  │  Webhooks  : ${`${baseUrl}/hooks/:channel`.padEnd(47)}│`,
    `  │  MCP HTTP  : ${`${baseUrl}/mcp`.padEnd(47)}│`,
    `  │  MCP Stdio : ${'devdock mcp'.padEnd(47)}│`,
    '  └──────────────────────────────────────────────────────────────┘',
    demo
      ? '  Demo mode active — sample emails, webhooks, logs, and SQLite DB seeded.'
      : '  Ready. Press Ctrl+C to stop.',
    '',
  ];
  process.stdout.write(lines.join('\n'));
}

async function isDevDockRunning(host: string, port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://${host}:${port}/api/health`, {
      signal: AbortSignal.timeout(800),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { service?: string };
    return data.service === 'devdock';
  } catch {
    return false;
  }
}

async function forwardLogToServer(
  host: string,
  port: number,
  line: string,
  source: string,
  defaultLevel: LogLevel,
): Promise<void> {
  try {
    await fetch(`http://${host}:${port}/api/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ line, source, level: defaultLevel }),
      signal: AbortSignal.timeout(1500),
    });
  } catch {
    // Do not disrupt child process output if log forwarding fails
  }
}

const program = new Command();

program
  .name('devdock')
  .description('Local developer cockpit for emails, webhooks, logs, SQLite DBs, and MCP')
  .version('0.1.0');

program
  .command('start', { isDefault: true })
  .description('Start DevDock dashboard, SMTP server, webhook catcher, and MCP server')
  .option('-p, --port <number>', 'HTTP dashboard, webhook & MCP port', '4310')
  .option('--smtp-port <number>', 'Local SMTP server port', '1025')
  .option('--host <host>', 'Bind host', '127.0.0.1')
  .option('-d, --dir <path>', 'Workspace directory to scan for SQLite databases', process.cwd())
  .option('--pg <url>', 'Additional Postgres connection URL to expose in DB Explorer')
  .option('--replay-target <url>', 'Default target URL for webhook replay')
  .option('--demo', 'Seed realistic demo emails, webhooks, logs, and sample SQLite DB', false)
  .option('--memory', 'Use in-memory storage instead of .devdock/devdock.db', false)
  .action(async (opts) => {
    const runtime = await startDevDock({
      httpPort: Number(opts.port),
      smtpPort: Number(opts.smtpPort),
      host: opts.host,
      workspaceDir: opts.dir,
      postgresUrls: opts.pg ? [String(opts.pg)] : [],
      defaultReplayTarget: opts.replayTarget,
      demo: Boolean(opts.demo),
      inMemory: Boolean(opts.memory),
    });

    printBanner(runtime.httpPort, runtime.smtpPort, runtime.config.host, Boolean(opts.demo));

    const shutdown = async () => {
      process.stdout.write('\nShutting down DevDock...\n');
      await runtime.close();
      process.exit(0);
    };
    process.on('SIGINT', () => void shutdown());
    process.on('SIGTERM', () => void shutdown());
  });

program
  .command('run')
  .description('Run a dev command and stream its stdout/stderr logs into DevDock')
  .option('-p, --port <number>', 'DevDock HTTP port', '4310')
  .option('--smtp-port <number>', 'Local SMTP port (when starting embedded DevDock)', '1025')
  .option('--host <host>', 'DevDock host', '127.0.0.1')
  .option('-s, --source <name>', 'Log source label (defaults to command name)')
  .option('-d, --dir <path>', 'Workspace directory', process.cwd())
  .argument('<command...>', 'Command and arguments to execute (e.g. devdock run -- npm run dev)')
  .action(async (commandArgs: string[], opts) => {
    if (!commandArgs || commandArgs.length === 0) {
      process.stderr.write('Error: provide a command after `devdock run -- <cmd>`\n');
      process.exit(1);
    }

    const host = String(opts.host);
    const port = Number(opts.port);
    const smtpPort = Number(opts.smtpPort);
    const [cmd, ...args] = commandArgs;
    const source = String(opts.source || path.basename(cmd));

    let runtime: DevDockRuntime | null = null;
    const alreadyRunning = await isDevDockRunning(host, port);
    if (!alreadyRunning) {
      runtime = await startDevDock({
        httpPort: port,
        smtpPort,
        host,
        workspaceDir: opts.dir,
      });
      printBanner(runtime.httpPort, runtime.smtpPort, host, false);
    } else {
      process.stdout.write(`[devdock] Streaming "${commandArgs.join(' ')}" -> http://${host}:${port}\n`);
    }

    const child = spawn(cmd, args, {
      stdio: ['inherit', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
      env: {
        ...process.env,
        DEVDOCK_URL: `http://${host}:${port}`,
        SMTP_HOST: host,
        SMTP_PORT: String(smtpPort),
      },
    });

    const ingestStream = (stream: NodeJS.ReadableStream, out: NodeJS.WriteStream, level: LogLevel) => {
      const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
      rl.on('line', (line) => {
        out.write(`${line}\n`);
        if (runtime) {
          runtime.logs.ingestLine(line, { source, defaultLevel: level });
        } else {
          void forwardLogToServer(host, port, line, source, level);
        }
      });
    };

    if (child.stdout) ingestStream(child.stdout, process.stdout, 'info');
    if (child.stderr) ingestStream(child.stderr, process.stderr, 'error');

    const forwardSignal = (sig: NodeJS.Signals) => {
      if (!child.killed) {
        child.kill(sig);
      }
    };
    process.on('SIGINT', () => forwardSignal('SIGINT'));
    process.on('SIGTERM', () => forwardSignal('SIGTERM'));

    child.on('exit', async (code, signal) => {
      if (runtime) {
        await runtime.close();
      }
      if (signal) {
        process.kill(process.pid, signal);
        return;
      }
      process.exit(code ?? 0);
    });
  });

program
  .command('mcp')
  .description('Start DevDock MCP server over stdio for Cursor, Claude Code, Windsurf, or Antigravity')
  .option('-d, --dir <path>', 'Workspace directory containing .devdock and local SQLite files', process.cwd())
  .option('--pg <url>', 'Additional Postgres connection URL to expose in DB Explorer')
  .option('-p, --port <number>', 'DevDock HTTP port metadata', '4310')
  .option('--smtp-port <number>', 'DevDock SMTP port metadata', '1025')
  .action(async (opts) => {
    const workspaceDir = path.resolve(opts.dir);
    const dbPath = path.join(workspaceDir, '.devdock', 'devdock.db');
    const storage = new DevDockStorage({ dbPath });
    const events = new DevDockEventBus();
    const webhooks = new WebhookService(storage, events);
    const dbExplorer = new DbExplorerService(
      workspaceDir,
      dbPath,
      opts.pg ? [String(opts.pg)] : [],
    );

    await startStdioMcpServer({
      storage,
      webhooks,
      dbExplorer,
      httpPort: Number(opts.port),
      smtpPort: Number(opts.smtpPort),
      workspaceDir,
    });
  });

program
  .command('init')
  .description('Configure .gitignore and MCP integration for Cursor, Claude Code, and VS Code')
  .option('-d, --dir <path>', 'Target project directory', process.cwd())
  .option('--client <name>', 'Client config to write: cursor, claude, vscode, or all', 'all')
  .option('--transport <type>', 'MCP transport: stdio or http', 'stdio')
  .option('-p, --port <number>', 'DevDock HTTP port (for http transport)', '4310')
  .action((opts) => {
    const result = runDevDockInit({
      workspaceDir: opts.dir,
      client: opts.client as InitClient,
      transport: opts.transport as InitTransport,
      port: Number(opts.port),
    });
    process.stdout.write('\nDevDock initialized!\n');
    for (const file of result.updatedFiles) {
      process.stdout.write(`  ✓ Updated ${file}\n`);
    }
    process.stdout.write('\nNext:\n  npx devdock-mcp --demo\n  npx devdock-mcp run -- npm run dev\n\n');
  });

program.parseAsync(process.argv).catch((err) => {
  process.stderr.write(`Fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
