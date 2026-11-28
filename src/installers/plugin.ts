import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Command, PluginItem } from '../catalog/types.ts';
import { capture, exec } from '../exec.ts';
import type { Target } from '../target.ts';
import type { Change, InstallContext, Installer } from './types.ts';

interface InstalledPlugin {
  id: string;
  scope: string;
  projectPath?: string;
}

interface KnownMarketplace {
  name: string;
}

function claudeScope(target: Target): 'user' | 'project' {
  return target.scope === 'global' ? 'user' : 'project';
}

function addMarketplace(item: PluginItem, target: Target): Command {
  const args = [
    'plugin',
    'marketplace',
    'add',
    item.marketplace.source,
    '--scope',
    claudeScope(target),
  ];
  return { cmd: 'claude', args };
}

function installPlugin(item: PluginItem, target: Target): Command {
  const id = `${item.plugin}@${item.marketplace.name}`;
  return { cmd: 'claude', args: ['plugin', 'install', id, '--scope', claudeScope(target)] };
}

async function listJson<T>(subcommand: string[], target: Target): Promise<T[]> {
  const stdout = await capture(
    { cmd: 'claude', args: ['plugin', ...subcommand, '--json'] },
    { cwd: target.projectDir, env: target.env },
  );
  return JSON.parse(stdout) as T[];
}

async function projectDeclares(marketplace: string, target: Target): Promise<boolean> {
  try {
    const raw = await readFile(join(target.dir, 'settings.json'), 'utf8');
    const settings = JSON.parse(raw) as { extraKnownMarketplaces?: Record<string, unknown> };
    return Boolean(settings.extraKnownMarketplaces?.[marketplace]);
  } catch {
    return false;
  }
}

export class PluginInstaller implements Installer<PluginItem> {
  plan(item: PluginItem, target: Target): Change[] {
    return [addMarketplace(item, target), installPlugin(item, target)].map((command) => ({
      type: 'run',
      ...command,
    }));
  }

  async install(item: PluginItem, target: Target, { log, signal }: InstallContext): Promise<void> {
    const run = (command: Command) =>
      exec(command, { cwd: target.projectDir, env: target.env, signal, onLine: log });

    // A project declares its marketplace in its own settings, so a user-level one is not enough.
    const marketplaceReady =
      target.scope === 'global'
        ? (await listJson<KnownMarketplace>(['marketplace', 'list'], target)).some(
            (m) => m.name === item.marketplace.name,
          )
        : await projectDeclares(item.marketplace.name, target);
    if (marketplaceReady) log(`marketplace ${item.marketplace.name} already added`);
    else await run(addMarketplace(item, target));

    const installed = await listJson<InstalledPlugin>(['list'], target);
    const id = `${item.plugin}@${item.marketplace.name}`;
    const present = installed.some(
      (p) =>
        p.id === id &&
        p.scope === claudeScope(target) &&
        (target.scope === 'global' || p.projectPath === target.projectDir),
    );
    if (present) log(`${id} already installed`);
    else await run(installPlugin(item, target));
  }
}
