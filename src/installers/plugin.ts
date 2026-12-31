import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Command, PluginItem } from '../catalog/types.ts';
import { savedCollegium } from '../collegium-settings.ts';
import { capture, exec } from '../exec.ts';
import { updateSettingsFile } from '../settings.ts';
import type { Target } from '../target.ts';
import { t } from '../ui/locale.ts';
import { logWrite } from './messages.ts';
import type { Change, InstallContext, Installer } from './types.ts';

export const STRICT_PROJECT_PLUGIN_HINT =
  'Install with --scope project (uses the agent’s user cache)';

interface InstalledPlugin {
  enabled?: boolean;
  id: string;
  scope: string;
  projectPath?: string;
  entries?: { scope: string }[];
}

interface KnownMarketplace {
  name: string;
}

function pluginScope(target: Target): 'user' | 'project' {
  return target.scope === 'global' ? 'user' : 'project';
}

const pluginId = (item: PluginItem) => `${item.plugin}@${item.marketplace.name}`;

function addMarketplace(item: PluginItem, target: Target): Command {
  if (target.agent === 'codex')
    return { cmd: 'codex', args: ['plugin', 'marketplace', 'add', item.marketplace.source] };
  if (target.agent === 'omp') {
    return {
      cmd: 'omp',
      args: [
        'plugin',
        'marketplace',
        'add',
        item.marketplace.source,
        ...(target.scope === 'project' ? ['--scope', 'project'] : []),
      ],
    };
  }
  const args = [
    'plugin',
    'marketplace',
    'add',
    item.marketplace.source,
    '--scope',
    pluginScope(target),
  ];
  return { cmd: 'claude', args };
}

function installPlugin(item: PluginItem, target: Target): Command {
  if (target.agent === 'codex') return { cmd: 'codex', args: ['plugin', 'add', pluginId(item)] };
  if (target.agent === 'omp') {
    return {
      cmd: 'omp',
      args: ['plugin', 'install', '--scope', pluginScope(target), pluginId(item)],
    };
  }
  return {
    cmd: 'claude',
    args: ['plugin', 'install', pluginId(item), '--scope', pluginScope(target)],
  };
}

function configuration(item: PluginItem, target: Target): Command[] {
  if (
    target.scope !== 'global' ||
    target.agent !== 'claude' ||
    !item.collegium ||
    !Object.keys(item.collegium.changes).length
  )
    return [];
  const install = installPlugin(item, target);
  return [
    {
      cmd: install.cmd,
      args: [
        ...install.args,
        ...Object.entries(item.collegium.changes).flatMap(([key, value]) => [
          '--config',
          `${key}=${value}`,
        ]),
      ],
    },
  ];
}

/** omp fails on a repeated add or install, so both are looked up first. */
async function installOmp(item: PluginItem, target: Target, ctx: InstallContext): Promise<void> {
  const options = { cwd: target.projectDir, env: target.env, signal: ctx.signal };
  const run = (command: Command) => exec(command, { ...options, onLine: ctx.log });

  // `marketplace list` has no JSON output: rows are `  <name>  <source>`.
  const listed = await capture({ cmd: 'omp', args: ['plugin', 'marketplace', 'list'] }, options);
  const name = item.marketplace.name;
  if (listed.split('\n').some((row) => row.trim().split(/\s+/)[0] === name)) {
    ctx.log(t(`Marketplace ${name} jest już dodany.`, `marketplace ${name} already added`), 'info');
  } else {
    await run(addMarketplace(item, target));
  }

  const plugins = await capture({ cmd: 'omp', args: ['plugin', 'list', '--json'] }, options);
  const installed = (JSON.parse(plugins) as { marketplace?: InstalledPlugin[] }).marketplace ?? [];
  if (
    installed.some(
      (p) =>
        p.id === pluginId(item) &&
        (p.scope === pluginScope(target) ||
          p.entries?.some((e) => e.scope === pluginScope(target))),
    )
  ) {
    ctx.log(
      t(`Plugin ${pluginId(item)} jest już zainstalowany.`, `${pluginId(item)} already installed`),
      'unchanged',
    );
  } else {
    await run(installPlugin(item, target));
  }
}

async function installCodex(item: PluginItem, target: Target, ctx: InstallContext): Promise<void> {
  if (target.scope !== 'global') throw new Error('Codex plugins require user scope');
  const options = { cwd: target.projectDir, env: target.env, signal: ctx.signal };
  const run = (command: Command) => exec(command, { ...options, onLine: ctx.log });

  const raw = await capture(
    { cmd: 'codex', args: ['plugin', 'marketplace', 'list', '--json'] },
    options,
  );
  const { marketplaces } = JSON.parse(raw) as { marketplaces: KnownMarketplace[] };
  if (!marketplaces.some((m) => m.name === item.marketplace.name))
    await run(addMarketplace(item, target));
  await run(installPlugin(item, target));
}

/** A separate idempotent install keeps a rejected configuration distinct from an install failure. */
async function configureInstalledPlugin(item: PluginItem, target: Target, ctx: InstallContext) {
  const [configure] = configuration(item, target);
  if (!configure || !item.collegium) return;
  const { changes, pending } = item.collegium;

  try {
    await exec(configure, {
      cwd: target.projectDir,
      env: target.env,
      signal: ctx.signal,
      onLine: ctx.log,
    });
    const saved = await savedCollegium(target.dir);
    const confirmed = Object.entries(changes).every(
      ([key, value]) => saved[key as keyof typeof saved] === value,
    );
    if (confirmed) return;
  } catch {
    ctx.signal?.throwIfAborted();
  }

  Object.assign(pending, changes);
  ctx.log(
    t('Nie potwierdzono konfiguracji Collegium.', 'Could not verify Collegium configuration.'),
    'info',
  );
}

async function listJson<T>(
  subcommand: string[],
  target: Target,
  signal?: AbortSignal,
): Promise<T[]> {
  const stdout = await capture(
    { cmd: 'claude', args: ['plugin', ...subcommand, '--json'] },
    { cwd: target.projectDir, env: target.env, signal },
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
    if (target.scope === 'project' && target.strictProject && target.agent === 'claude') {
      return [
        {
          type: 'merge-settings',
          path: join(target.dir, 'settings.json'),
          entries: [pluginId(item)],
        },
        { type: 'run', ...addMarketplace(item, target), when: 'if missing' },
        { type: 'run', ...installPlugin(item, target), when: 'if missing' },
      ];
    }
    return [
      addMarketplace(item, target),
      installPlugin(item, target),
      ...configuration(item, target),
    ].map((command) => ({
      type: 'run',
      ...command,
    }));
  }

  async install(item: PluginItem, target: Target, ctx: InstallContext): Promise<void> {
    if (target.scope === 'project' && target.strictProject && target.agent === 'claude') {
      const path = join(target.dir, 'settings.json');
      const result = await updateSettingsFile(
        path,
        { plugin: { id: pluginId(item), marketplace: item.marketplace } },
        ctx.backups,
      );
      logWrite(ctx.log, result, path, ' ');
    }
    if (target.agent === 'omp') return installOmp(item, target, ctx);
    if (target.agent === 'codex') return installCodex(item, target, ctx);
    const { log, signal } = ctx;
    const run = (command: Command) =>
      exec(command, { cwd: target.projectDir, env: target.env, signal, onLine: log });

    // A non-strict project must declare the marketplace itself; a strict one already did so above.
    const marketplaceReady =
      target.scope === 'global' || target.strictProject
        ? (await listJson<KnownMarketplace>(['marketplace', 'list'], target, signal)).some(
            (m) => m.name === item.marketplace.name,
          )
        : await projectDeclares(item.marketplace.name, target);
    if (marketplaceReady)
      log(
        t(
          `Marketplace ${item.marketplace.name} jest już dodany.`,
          `marketplace ${item.marketplace.name} already added`,
        ),
        'info',
      );
    else await run(addMarketplace(item, target));

    const installed = await listJson<InstalledPlugin>(['list'], target, signal);
    const id = pluginId(item);
    const present = installed.find(
      (p) =>
        p.id === id &&
        p.scope === pluginScope(target) &&
        (target.scope === 'global' || p.projectPath === target.projectDir),
    );
    if (present?.enabled === false)
      throw new Error(
        t(
          `Plugin ${id} jest wyłączony. Włącz go w Claude Code i ponów instalację.`,
          `Plugin ${id} is disabled. Enable it in Claude Code and retry.`,
        ),
      );
    if (present)
      log(t(`Plugin ${id} jest już zainstalowany.`, `${id} already installed`), 'unchanged');
    else await run(installPlugin(item, target));

    await configureInstalledPlugin(item, target, ctx);
  }
}
