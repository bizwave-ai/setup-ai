import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Command, InstallerItem } from '../catalog/types.ts';
import { capture, exec } from '../exec.ts';
import { readIfExists } from '../fs.ts';
import type { Target } from '../target.ts';
import type { Change, InstallContext, Installer, Log } from './types.ts';

async function readMcpServer(
  userState: string,
  name: string,
): Promise<Record<string, unknown> | undefined> {
  const raw = await readIfExists(userState);
  if (!raw) return undefined;
  return JSON.parse(raw.toString()).mcpServers?.[name];
}

function addJson(name: string, entry: object): Command {
  return { cmd: 'claude', args: ['mcp', 'add-json', '-s', 'user', name, JSON.stringify(entry)] };
}

async function patchMcpServer(
  { name, fields }: NonNullable<InstallerItem['mcpServer']>,
  target: Target,
  log: Log,
): Promise<void> {
  const current = await readMcpServer(target.userState, name);
  if (!current) throw new Error(`MCP server ${name} is not registered in ${target.userState}`);
  const changed = Object.entries(fields).filter(
    ([key, value]) => JSON.stringify(current[key]) !== JSON.stringify(value),
  );
  if (changed.length === 0) {
    log(`MCP server ${name} already has ${Object.keys(fields).join(', ')}`);
    return;
  }

  const original = { type: 'stdio', ...current };
  await exec({ cmd: 'claude', args: ['mcp', 'remove', '-s', 'user', name] }, { onLine: log });
  try {
    await exec(addJson(name, { ...original, ...fields }), { onLine: log });
  } catch (error) {
    await exec(addJson(name, original)).catch(() => {});
    throw error;
  }
}

export class ExternalInstaller implements Installer<InstallerItem> {
  plan(item: InstallerItem, target: Target): Change[] {
    return [
      { type: 'run', ...item.install },
      ...(item.obsolete ?? []).map(
        (path): Change => ({ type: 'remove-file', path: join(target.dir, path) }),
      ),
      ...(item.mcpServer
        ? [
            {
              type: 'patch-mcp-server' as const,
              name: item.mcpServer.name,
              fields: Object.keys(item.mcpServer.fields),
            },
          ]
        : []),
    ];
  }

  async install(
    item: InstallerItem,
    target: Target,
    { log, signal }: InstallContext,
  ): Promise<void> {
    try {
      log(`found ${(await capture(item.detect)).trim()}`);
    } catch {
      throw new Error(`${item.detect.cmd} is not on PATH; install it first, then run again`);
    }
    if (item.mcpServer && (await readMcpServer(target.userState, item.mcpServer.name))) {
      log(`${item.label} is already set up`);
    } else {
      await exec(item.install, { cwd: target.projectDir, signal, onLine: log });
    }

    for (const path of item.obsolete ?? []) {
      await rm(join(target.dir, path), { force: true });
    }
    if (item.mcpServer) await patchMcpServer(item.mcpServer, target, log);
  }
}
