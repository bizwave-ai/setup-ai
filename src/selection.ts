import { CATEGORIES, ITEMS } from './catalog/catalog.ts';
import type { CategoryId, Command, Item, Scope } from './catalog/types.ts';
import {
  type ConfigDir,
  filesDir,
  findConfigDirs,
  globalTarget,
  resolveTarget,
  type Target,
} from './target.ts';

export interface Selection {
  categories: readonly CategoryId[];
  /** Categories to install globally; the rest go to the project. */
  global: readonly CategoryId[];
  /** Names of the config dirs global items go to; all of them when omitted. */
  instances?: readonly string[];
  /** Items from a --config profile, installed whatever the categories. */
  personal?: readonly Item[];
  /** Extra commands an installer item runs after its install, by item id. */
  postInstall?: Readonly<Record<string, readonly Command[]>>;
}

export interface PlannedItem {
  item: Item;
  target: Target;
  /** True when the item cannot go where its category was sent. */
  forced: boolean;
}

export const CATEGORY_IDS: readonly CategoryId[] = CATEGORIES.map((c) => c.id);

export function isCategoryId(value: string): value is CategoryId {
  return (CATEGORY_IDS as readonly string[]).includes(value);
}

/** Categories where the project/global choice changes anything. */
export function scopeChoices(categories: readonly CategoryId[]): CategoryId[] {
  return categories.filter((id) =>
    ITEMS.some((item) => item.category === id && item.scopes.length > 1),
  );
}

export function chosenConfigDirs(
  instances: readonly string[] | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ConfigDir[] {
  const all = findConfigDirs(env);
  if (!instances) return all;
  const unknown = instances.filter((name) => !all.some((config) => config.name === name));
  if (unknown.length > 0) {
    throw new Error(
      `unknown config dir ${unknown.join(', ')}; found ${all.map((c) => c.name).join(', ')}`,
    );
  }
  return all.filter((config) => instances.includes(config.name));
}

/**
 * Plugins and MCP servers live in each config dir; files are written once per real dir; a tool
 * or skill is installed once for the machine.
 */
function globalTargets(item: Item, configs: readonly ConfigDir[], projectDir: string): Target[] {
  switch (item.kind) {
    case 'plugin':
    case 'mcp':
      return configs.map((config) => globalTarget(config, projectDir));
    case 'installer':
      return configs.slice(0, 1).map((config) => globalTarget(config, projectDir));
    case 'skill':
      return configs.slice(0, 1).map((config) => ({
        ...globalTarget(config, projectDir),
        dir: filesDir(config.dir),
      }));
    case 'files': {
      const unseen = new Set(configs.map((config) => filesDir(config.dir)));
      const firstPerFilesDir = configs.filter((config) => unseen.delete(filesDir(config.dir)));
      return firstPerFilesDir.map((config) => ({
        ...globalTarget(config, projectDir),
        dir: filesDir(config.dir),
        name: undefined,
      }));
    }
  }
}

const supports = (item: Item, platform: NodeJS.Platform) =>
  !item.platforms || item.platforms.includes(platform);

/** Items of the chosen categories that this OS skips. */
export function unsupportedItems(
  categories: readonly CategoryId[],
  platform: NodeJS.Platform = process.platform,
): Item[] {
  return ITEMS.filter((item) => categories.includes(item.category) && !supports(item, platform));
}

export function resolveItems(
  selection: Selection,
  projectDir: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): PlannedItem[] {
  const configs = chosenConfigDirs(selection.instances, env);
  const catalog = ITEMS.filter((item) => selection.categories.includes(item.category));
  const skills = new Set(catalog.flatMap((item) => (item.kind === 'skill' ? [item.skill] : [])));
  // A profile may list a skill the catalog also offers; one install is enough.
  const personal = (selection.personal ?? []).filter(
    (item) => item.kind !== 'skill' || !skills.has(item.skill),
  );
  const chosen = [...catalog, ...personal]
    .filter((item) => supports(item, platform))
    .map((item) => {
      const extra = selection.postInstall?.[item.id];
      return item.kind === 'installer' && extra
        ? { ...item, postInstall: [...(item.postInstall ?? []), ...extra] }
        : item;
    });
  return chosen.flatMap((item) => {
    const wanted: Scope =
      item.category === 'personal' || selection.global.includes(item.category)
        ? 'global'
        : 'project';
    const scope = item.scopes.includes(wanted) ? wanted : (item.scopes[0] ?? wanted);
    const forced = scope !== wanted;
    const targets =
      scope === 'global'
        ? globalTargets(item, configs, projectDir)
        : [resolveTarget('project', projectDir, env)];
    return targets.map((target) => ({ item, target, forced }));
  });
}
