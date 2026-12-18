import { serve, type ServerType } from '@hono/node-server';
import path from 'node:path';
import { createDevDockApp } from './app.js';
import { DbExplorerService } from './db-explorer.js';
import { seedDemoData } from './demo.js';
import { DevDockEventBus } from './events.js';
import { LogService } from './logs.js';
import { DevDockSmtpServer } from './smtp.js';
import { DevDockStorage } from './storage.js';
import type { DevDockConfig } from './types.js';
import { WebhookService } from './webhooks.js';

export interface DevDockRuntimeOptions {
  httpPort?: number;
  smtpPort?: number;
  host?: string;
  workspaceDir?: string;
  dataDir?: string;
  inMemory?: boolean;
  demo?: boolean;
  defaultReplayTarget?: string;
  uiDistDir?: string;
  postgresUrls?: string[];
}

export interface DevDockRuntime {
  config: DevDockConfig;
  storage: DevDockStorage;
  events: DevDockEventBus;
  smtp: DevDockSmtpServer;
  webhooks: WebhookService;
  logs: LogService;
  dbExplorer: DbExplorerService;
  httpServer: ServerType;
  httpPort: number;
  smtpPort: number;
  seedDemo: () => Promise<{ seeded: boolean; details: Record<string, number> }>;
  close: () => Promise<void>;
}

export async function startDevDock(options: DevDockRuntimeOptions = {}): Promise<DevDockRuntime> {
  const workspaceDir = path.resolve(options.workspaceDir ?? process.cwd());
  const dataDir = path.resolve(options.dataDir ?? path.join(workspaceDir, '.devdock'));
  const dbPath = options.inMemory ? ':memory:' : path.join(dataDir, 'devdock.db');
  const host = options.host ?? '127.0.0.1';
  const requestedHttpPort = options.httpPort ?? 4310;
  const requestedSmtpPort = options.smtpPort ?? 1025;

  const storage = new DevDockStorage({ dbPath });
  const events = new DevDockEventBus();
  const smtp = new DevDockSmtpServer(requestedSmtpPort, host, storage, events);
  const webhooks = new WebhookService(storage, events);
  const logs = new LogService(storage, events);
  const dbExplorer = new DbExplorerService(workspaceDir, dbPath, options.postgresUrls ?? []);

  const smtpPort = await smtp.start();

  const seedDemo = async () =>
    seedDemoData({
      smtp,
      webhooks,
      logs,
      dataDir,
    });

  let actualHttpPort = requestedHttpPort;
  const appDeps = {
    storage,
    events,
    webhooks,
    logs,
    dbExplorer,
    httpPort: actualHttpPort,
    smtpPort,
    workspaceDir,
    defaultReplayTarget: options.defaultReplayTarget,
    uiDistDir: options.uiDistDir,
    onSeedDemo: seedDemo,
  };
  const app = createDevDockApp(appDeps);

  const httpServer = await new Promise<ServerType>((resolve, reject) => {
    const server = serve(
      {
        fetch: app.fetch,
        port: requestedHttpPort,
        hostname: host,
      },
      (info) => {
        actualHttpPort = info.port;
        appDeps.httpPort = info.port;
        resolve(server);
      },
    );
    server.on('error', reject);
  });

  if (options.demo) {
    await seedDemo();
  }

  return {
    config: {
      httpPort: actualHttpPort,
      smtpPort,
      host,
      workspaceDir,
      dataDir,
      dbPath,
      defaultReplayTarget: options.defaultReplayTarget,
    },
    storage,
    events,
    smtp,
    webhooks,
    logs,
    dbExplorer,
    httpServer,
    httpPort: actualHttpPort,
    smtpPort,
    seedDemo,
    close: async () => {
      await smtp.close();
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
      storage.close();
    },
  };
}
