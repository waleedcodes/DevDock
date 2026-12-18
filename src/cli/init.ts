import fs from 'node:fs';
import path from 'node:path';

export type InitClient = 'cursor' | 'claude' | 'vscode' | 'all';
export type InitTransport = 'stdio' | 'http';

export interface InitOptions {
  workspaceDir: string;
  client?: InitClient;
  transport?: InitTransport;
  port?: number;
}

export interface InitResult {
  updatedFiles: string[];
  gitignoreUpdated: boolean;
}

function upsertJsonMcpConfig(
  filePath: string,
  rootKey: 'mcpServers' | 'servers',
  entry: Record<string, unknown>,
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let existing: Record<string, unknown> = {};
  if (fs.existsSync(filePath)) {
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (raw) {
      existing = JSON.parse(raw) as Record<string, unknown>;
    }
  }

  const currentSection =
    existing[rootKey] && typeof existing[rootKey] === 'object' && !Array.isArray(existing[rootKey])
      ? (existing[rootKey] as Record<string, unknown>)
      : {};

  existing[rootKey] = {
    ...currentSection,
    devdock: entry,
  };

  fs.writeFileSync(filePath, `${JSON.stringify(existing, null, 2)}\n`, 'utf8');
}

function ensureGitignore(workspaceDir: string): boolean {
  const gitignorePath = path.join(workspaceDir, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    fs.writeFileSync(gitignorePath, '.devdock/\n', 'utf8');
    return true;
  }

  const content = fs.readFileSync(gitignorePath, 'utf8');
  const lines = content.split(/\r?\n/).map((l) => l.trim());
  if (lines.includes('.devdock') || lines.includes('.devdock/')) {
    return false;
  }

  const suffix = content.endsWith('\n') || content.length === 0 ? '' : '\n';
  fs.writeFileSync(gitignorePath, `${content}${suffix}.devdock/\n`, 'utf8');
  return true;
}

export function runDevDockInit(options: InitOptions): InitResult {
  const workspaceDir = path.resolve(options.workspaceDir);
  const client = options.client ?? 'all';
  const transport = options.transport ?? 'stdio';
  const port = options.port ?? 4310;

  const entry =
    transport === 'http'
      ? { url: `http://127.0.0.1:${port}/mcp` }
      : { command: 'npx', args: ['-y', '@waleedcodes/devdock', 'mcp', '--dir', '.'] };

  const vscodeEntry =
    transport === 'http'
      ? { type: 'http', url: `http://127.0.0.1:${port}/mcp` }
      : { type: 'stdio', command: 'npx', args: ['-y', '@waleedcodes/devdock', 'mcp', '--dir', '.'] };

  const updatedFiles: string[] = [];

  if (client === 'cursor' || client === 'all') {
    const target = path.join(workspaceDir, '.cursor', 'mcp.json');
    upsertJsonMcpConfig(target, 'mcpServers', entry);
    updatedFiles.push('.cursor/mcp.json');
  }

  if (client === 'claude' || client === 'all') {
    const target = path.join(workspaceDir, '.mcp.json');
    upsertJsonMcpConfig(target, 'mcpServers', entry);
    updatedFiles.push('.mcp.json');
  }

  if (client === 'vscode' || client === 'all') {
    const target = path.join(workspaceDir, '.vscode', 'mcp.json');
    upsertJsonMcpConfig(target, 'servers', vscodeEntry);
    updatedFiles.push('.vscode/mcp.json');
  }

  const gitignoreUpdated = ensureGitignore(workspaceDir);
  if (gitignoreUpdated) {
    updatedFiles.push('.gitignore');
  }

  return { updatedFiles, gitignoreUpdated };
}
