import type { Item, ItemKind } from '../catalog/types.ts';
import type { Target } from '../target.ts';
import { ExternalInstaller } from './external.ts';
import { FileInstaller } from './files.ts';
import { McpInstaller } from './mcp.ts';
import { PluginInstaller } from './plugin.ts';
import { SkillInstaller } from './skill.ts';
import type { Change, InstallContext, Installer } from './types.ts';

/** A new item kind without an installer here fails the typecheck. */
const installers: { [K in ItemKind]: Installer<Extract<Item, { kind: K }>> } = {
  plugin: new PluginInstaller(),
  files: new FileInstaller(),
  installer: new ExternalInstaller(),
  mcp: new McpInstaller(),
  skill: new SkillInstaller(),
};

function installerFor(item: Item): Installer<Item> {
  return installers[item.kind] as Installer<Item>;
}

export function planItem(item: Item, target: Target): Change[] {
  return installerFor(item).plan(item, target);
}

export function installItem(item: Item, target: Target, ctx: InstallContext): Promise<void> {
  return installerFor(item).install(item, target, ctx);
}
