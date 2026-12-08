import { basename, join } from 'node:path';
import { CATEGORIES, ITEMS, narrowRuleItem } from './catalog/catalog.ts';
import type { Agent, CategoryId, Command, Item, Scope } from './catalog/types.ts';
import { sectionId } from './claude-md.ts';
import {
  type ConfigDir,
  filesDir,
  findConfigDirs,
  globalTarget,
  homeOf,
  resolveTarget,
  sharedAgentsDir,
  type Target,
} from './target.ts';

export interface Selection {
  categories: readonly CategoryId[];
  rules?: readonly string[];
  /** Categories to install globally; the rest go to the project. */
  global: readonly CategoryId[];
  /** Names of the config dirs global items go to; all of them when omitted. */
  instances?: readonly string[];
  /** Items from a --config profile, installed whatever the categories. */
  personal?: readonly Item[];
  /** Extra commands an installer item runs after its install, by item id. */
  postInstall?: Readonly<Record<string, readonly Command[]>>;
  /** Sections built from the user's answers, each replacing the catalog fragment with its id. */
  sections?: readonly { id: string; text: string }[];
}

export interface PlannedItem {
  item: Item;
  target: Target;
  /** True when the item cannot go where its category was sent. */
  forced: boolean;
  commandCopy?: { from: string; path: string };
}

export const CATEGORY_IDS: readonly CategoryId[] = CATEGORIES.map((c) => c.id);

export function isCategoryId(value: string): value is CategoryId {
  return (CATEGORY_IDS as readonly string[]).includes(value);
}

type CatalogSelection = Pick<Selection, 'categories' | 'rules' | 'sections'>;

function selectedCatalog({ categories, rules, sections }: CatalogSelection): Item[] {
  const allowed = rules && new Set(rules);
  const items: Item[] = [];
  for (const item of ITEMS) {
    if (!categories.includes(item.category)) continue;
    const selected = allowed ? narrowRuleItem(item, allowed) : item;
    if (selected) items.push(withSections(selected, sections ?? []));
  }
  return items;
}

function withSections(item: Item, sections: NonNullable<Selection['sections']>): Item {
  if (item.kind !== 'files' || !item.claudeMd || sections.length === 0) return item;
  const claudeMd = item.claudeMd.map(
    (source) => sections.find(({ id }) => id === sectionId(source)) ?? source,
  );
  return { ...item, claudeMd };
}

/** Whether the selection installs a catalog item that writes this CLAUDE.md section. */
export function selectsSection(selection: CatalogSelection, id: string): boolean {
  return selectedCatalog(selection).some(
    (item) => item.kind === 'files' && item.claudeMd?.some((source) => sectionId(source) === id),
  );
}

/** The catalog fragment that writes this CLAUDE.md section, when the selection installs it. */
export function selectedFragment(selection: CatalogSelection, id: string): string | undefined {
  for (const item of selectedCatalog(selection)) {
    if (item.kind !== 'files') continue;
    const fragment = item.claudeMd?.find((source) => sectionId(source) === id);
    if (typeof fragment === 'string') return fragment;
  }
  return undefined;
}

/** Categories where the project/global choice changes anything. */
export function scopeChoices(
  selection: CatalogSelection,
  platform: NodeJS.Platform = process.platform,
): CategoryId[] {
  const items = selectedCatalog(selection);
  return selection.categories.filter((id) =>
    items.some(
      (item) => item.category === id && item.scopes.length > 1 && supports(item, platform),
    ),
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

const agentsOf = (item: Item): readonly Agent[] => item.agents ?? ['claude'];

/**
 * Plugins and MCP servers live in each config dir; files are written once per real dir; a tool
 * is installed once for the machine, and a skill once for Claude and once for the other agents.
 */
function globalTargets(
  item: Item,
  configs: readonly ConfigDir[],
  projectDir: string,
  env: NodeJS.ProcessEnv,
): Target[] {
  const mine = configs.filter((config) => agentsOf(item).includes(config.agent));
  switch (item.kind) {
    case 'plugin':
    case 'mcp':
      return mine.map((config) => globalTarget(config, projectDir));
    case 'installer':
    case 'shell-init':
      return mine.slice(0, 1).map((config) => globalTarget(config, projectDir));
    case 'skill': {
      const claude = mine.find((config) => config.agent === 'claude');
      const others = mine.filter((config) => config.agent !== 'claude');
      const targets: Target[] = [];
      if (claude) targets.push(globalTarget(claude, projectDir));
      if (others[0]) {
        targets.push({
          ...globalTarget(others[0], projectDir),
          dir: sharedAgentsDir(env),
          name: others.map((config) => config.name).join(', '),
        });
      }
      return targets;
    }
    case 'files': {
      const unseen = new Set(mine.map((config) => filesDir(config.dir)));
      const firstPerFilesDir = mine.filter((config) => unseen.delete(filesDir(config.dir)));
      return firstPerFilesDir.map((config) => ({
        ...globalTarget(config, projectDir),
        dir: filesDir(config.dir),
        // Claude's dirs may share these files, so no single instance name fits them.
        name: config.agent === 'claude' ? undefined : config.name,
        agentsDir: config.agent === 'claude' ? undefined : sharedAgentsDir(env),
      }));
    }
  }
}

const supports = (item: Item, platform: NodeJS.Platform) =>
  !item.platforms || item.platforms.includes(platform);

/** Items of the chosen categories that an agent does not get. */
export function itemsNotFor(agent: Agent, selection: CatalogSelection): Item[] {
  return selectedCatalog(selection).filter((item) => !agentsOf(item).includes(agent));
}

/** Items of the chosen categories that this OS skips. */
export function unsupportedItems(
  selection: CatalogSelection,
  platform: NodeJS.Platform = process.platform,
): Item[] {
  return selectedCatalog(selection).filter((item) => !supports(item, platform));
}

export function resolveItems(
  selection: Selection,
  projectDir: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): PlannedItem[] {
  const configs = chosenConfigDirs(selection.instances, env);
  const catalog = selectedCatalog(selection);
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
        ? globalTargets(item, configs, projectDir, env)
        : [resolveTarget('project', projectDir, env)];
    const from = item.kind === 'files' ? item.bundledCommand : undefined;
    return targets.map((target, index) => ({
      item,
      target,
      forced,
      ...(index === 0 && from
        ? { commandCopy: { from, path: join(homeOf(env), '.local', 'bin', basename(from)) } }
        : {}),
    }));
  });
}
