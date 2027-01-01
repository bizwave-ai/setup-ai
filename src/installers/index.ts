import type { Item, ItemKind } from '../catalog/types.ts';
import { BROWSER_RUNTIME } from '../dependencies.ts';
import type { Target } from '../target.ts';
import { AgentBrowserInstaller } from './agent-browser.ts';
import { ExternalInstaller } from './external.ts';
import { FileInstaller } from './files.ts';
import { McpInstaller } from './mcp.ts';
import { PluginInstaller } from './plugin.ts';
import { ShellInitInstaller } from './shell-init.ts';
import { SkillInstaller } from './skill.ts';
import type { Change, InstallContext, Installer } from './types.ts';

/** A new item kind without an installer here fails the typecheck. */
const installers: { [K in ItemKind]: Installer<Extract<Item, { kind: K }>> } = {
  plugin: new PluginInstaller(),
  files: new FileInstaller(),
  installer: new ExternalInstaller(),
  mcp: new McpInstaller(),
  skill: new SkillInstaller(),
  'shell-init': new ShellInitInstaller(),
};

function installerFor(item: Item, platform: NodeJS.Platform): Installer<Item> {
  if (item.kind === 'installer' && item.id === BROWSER_RUNTIME) {
    return new AgentBrowserInstaller(platform);
  }
  return installers[item.kind] as Installer<Item>;
}

export function planItem(item: Item, target: Target, platform: NodeJS.Platform): Change[] {
  return installerFor(item, platform).plan(item, target);
}

export function installItem(
  item: Item,
  target: Target,
  ctx: InstallContext,
  platform: NodeJS.Platform,
): Promise<void> {
  return installerFor(item, platform).install(item, target, ctx);
}
