import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Command, PluginItem } from '../catalog/types.ts';
import { capture, exec } from '../exec.ts';
import { updateSettingsFile } from '../settings.ts';
import type { Target } from '../target.ts';
import type { Change, InstallContext, Installer } from './types.ts';

export const STRICT_PROJECT_PLUGIN_HINT =
  'Declare for Claude Code; activation is handled by Claude after workspace trust';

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

const pluginId = (item: PluginItem) => `${item.plugin}@${item.marketplace.name}`;

function addMarketplace(item: PluginItem, target: Target): Command {
  if (target.agent === 'omp') {
    return { cmd: 'omp', args: ['plugin', 'marketplace', 'add', item.marketplace.source] };
  }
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
  if (target.agent === 'omp') {
    return { cmd: 'omp', args: ['plugin', 'install', '--scope', 'user', pluginId(item)] };
  }
  return {
    cmd: 'claude',
    args: ['plugin', 'install', pluginId(item), '--scope', claudeScope(target)],
  };
}

/** omp fails on a repeated add or install, so both are looked up first. */
async function installOmp(item: PluginItem, target: Target, ctx: InstallContext): Promise<void> {
  const options = { cwd: target.projectDir, env: target.env };
  const run = (command: Command) =>
    exec(command, { ...options, signal: ctx.signal, onLine: ctx.log });

  // `marketplace list` has no JSON output: rows are `  <name>  <source>`.
  const listed = await capture({ cmd: 'omp', args: ['plugin', 'marketplace', 'list'] }, options);
  const name = item.marketplace.name;
  if (listed.split('\n').some((row) => row.trim().split(/\s+/)[0] === name)) {
    ctx.log(`marketplace ${name} already added`);
  } else {
    await run(addMarketplace(item, target));
  }

  const plugins = await capture({ cmd: 'omp', args: ['plugin', 'list', '--json'] }, options);
  const installed = (JSON.parse(plugins) as { marketplace?: InstalledPlugin[] }).marketplace ?? [];
  if (installed.some((p) => p.id === pluginId(item) && p.scope === 'user')) {
    ctx.log(`${pluginId(item)} already installed`);
  } else {
    await run(installPlugin(item, target));
  }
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
    if (target.scope === 'project' && target.strictProject) {
      return [
        {
          type: 'merge-settings',
          path: join(target.dir, 'settings.json'),
          entries: [`${pluginId(item)} (${STRICT_PROJECT_PLUGIN_HINT})`],
        },
      ];
    }
    return [addMarketplace(item, target), installPlugin(item, target)].map((command) => ({
      type: 'run',
      ...command,
    }));
  }

  async install(item: PluginItem, target: Target, ctx: InstallContext): Promise<void> {
    if (target.scope === 'project' && target.strictProject) {
      const path = join(target.dir, 'settings.json');
      const result = await updateSettingsFile(
        path,
        { plugin: { id: pluginId(item), marketplace: item.marketplace } },
        ctx.backups,
      );
      ctx.log(`${result} ${path}`);
      return;
    }
    if (target.agent === 'omp') return installOmp(item, target, ctx);
    const { log, signal } = ctx;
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
    const id = pluginId(item);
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
