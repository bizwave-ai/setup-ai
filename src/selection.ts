import { basename, join } from 'node:path';
import {
  ALL_AGENTS,
  CATEGORIES,
  ITEMS,
  narrowRuleItem,
  RULE_CHOICES,
  RULE_GROUPS,
} from './catalog/catalog.ts';
import type { Agent, CategoryId, FilesItem, Item, Scope } from './catalog/types.ts';
import {
  type ItemRef,
  reconcilePlacement,
  requiredItems,
  type SelectionReadiness,
} from './dependencies.ts';
import { PROJECT_DOCUMENT } from './project-instructions.ts';
import {
  type ConfigDir,
  filesDir,
  findConfigDirs,
  globalTarget,
  homeOf,
  outputStylesDir,
  resolveTarget,
  sharedAgentsDir,
  type Target,
} from './target.ts';

/** The last scope is the default. */
export const PLACEMENT_SCOPES = ['project', 'global-and-project'] as const;
export type PlacementScope = (typeof PLACEMENT_SCOPES)[number];

export interface PlacementOptions {
  agents?: readonly Agent[];
  scope?: PlacementScope;
  globalItems?: readonly string[];
  projectItems?: readonly string[];
}

export interface Selection extends PlacementOptions {
  categories: readonly CategoryId[];
  rules?: readonly string[];
  global: readonly CategoryId[];
  instances?: readonly string[];
  personal?: readonly Item[];
}

export interface PlannedItem {
  item: Item;
  target: Target;
  /** True when the item cannot go where its category was sent. */
  forced: boolean;
  requiredItems?: readonly ItemRef[];
  commandCopies?: readonly { from: string; path: string }[];
}

export const CATEGORY_IDS: readonly CategoryId[] = CATEGORIES.map((c) => c.id);

export function isCategoryId(value: string): value is CategoryId {
  return (CATEGORY_IDS as readonly string[]).includes(value);
}

interface Leaf {
  id: string;
  item: Item;
  label: string;
  hint?: string;
  rule?: boolean;
}

const catalogLeaves: readonly Leaf[] = ITEMS.flatMap((item): Leaf[] => {
  if (item.partOf) return [];
  const choices = RULE_CHOICES.filter(({ itemId }) => itemId === item.id);
  return choices.length
    ? choices.map(({ id, label, hint }) => ({ id, item, label, hint, rule: true }))
    : [{ id: item.id, item, label: item.label }];
});

/** Catalog hint parts the placement pickers replace with their own agent and scope hints. */
const PLACEMENT_HINT_PARTS = new Set(['Claude only', 'global only', 'project only']);

export const PLACEMENT_IDS: readonly string[] = catalogLeaves.map(({ id }) => id);
export const PERSONAL_SECTION = 'personal-section';

export const canonicalItemId = (id: string) => (id === 'test-writing' ? 'tests' : id);
export const usesLegacyTestWriting = (options: PlacementOptions) =>
  [options.globalItems, options.projectItems].some((ids) => ids?.includes('test-writing'));
export const AGENT_LABELS: Readonly<Record<Agent, string>> = {
  claude: 'Claude Code',
  codex: 'Codex',
  omp: 'oh-my-pi',
};

export function validatePlacement(
  options: PlacementOptions,
  personal: readonly Item[] = [],
  path?: string,
): void {
  const fail = (message: string): never => {
    throw new Error(path ? `${path}: ${message}` : message);
  };
  const { agents, scope, globalItems, projectItems } = options;
  if (agents && !agents.length) fail('agents must select at least one agent');
  const unknownAgents = agents?.filter((agent) => !ALL_AGENTS.includes(agent));
  if (unknownAgents?.length)
    fail(`unknown agents: ${unknownAgents.join(', ')}; choose ${ALL_AGENTS.join(', ')}`);
  if (scope !== undefined && !(PLACEMENT_SCOPES as readonly string[]).includes(scope)) {
    fail(`unknown scope ${scope}; choose ${PLACEMENT_SCOPES.join(' or ')}`);
  }
  const catalogIds = new Set([...ITEMS.map(({ id }) => id), ...PLACEMENT_IDS]);
  const ids = new Set([...PLACEMENT_IDS, PERSONAL_SECTION]);
  for (const { id } of personal) {
    if (catalogIds.has(id) || ids.has(id)) fail(`duplicate item ID: ${id}`);
    ids.add(id);
  }
  for (const value of [...(globalItems ?? []), ...(projectItems ?? [])]) {
    const id = canonicalItemId(value);
    const whole = ITEMS.find((item) => item.id === id)?.partOf;
    if (whole) fail(`${id} installs with ${whole}; list ${whole} instead`);
    if (!ids.has(id)) fail(`unknown item ID: ${id}`);
  }
  const duplicate = globalItems
    ?.map(canonicalItemId)
    .find((id) => projectItems?.map(canonicalItemId).includes(id));
  if (duplicate)
    fail(`item ${duplicate} is in both globalItems and projectItems; choose one scope`);
  if (scope === 'project' && globalItems?.length) {
    fail('globalItems must be empty with project-only scope');
  }
}

export function chosenConfigDirs(
  instances: readonly string[] | undefined,
  env: NodeJS.ProcessEnv = process.env,
  explicitAgents?: readonly Agent[],
): ConfigDir[] {
  const all = findConfigDirs(env, explicitAgents);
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
      if (hasOutputStyle(item)) return outputStyleTargets(mine, projectDir);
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

const hasOutputStyle = (item: FilesItem): boolean =>
  item.files.some((path) => path.startsWith('output-styles/'));

/** Instances that share settings.json select the same style, so each needs the file in its own dir. */
function outputStyleTargets(configs: readonly ConfigDir[], projectDir: string): Target[] {
  const placeOf = ({ dir }: ConfigDir) => `${filesDir(dir)}\n${outputStylesDir(dir)}`;
  const unseen = new Set(configs.map(placeOf));
  return configs
    .filter((config) => unseen.delete(placeOf(config)))
    .map((config) => globalTarget(config, projectDir));
}

const supports = (item: Item, platform: NodeJS.Platform) =>
  !item.platforms || item.platforms.includes(platform);

function availableProjectAgents(item: Item): readonly Agent[] {
  if (item.kind === 'files')
    return item.claudeMd?.length || item.hooks?.length ? agentsOf(item) : ['claude'];
  if (item.kind === 'skill' || item.kind === 'mcp') return agentsOf(item);
  // Codex plugin add only supports user installations.
  return item.kind === 'plugin' ? agentsOf(item).filter((agent) => agent !== 'codex') : [];
}

function selectedByLegacyPluginCategory(leaf: Leaf, selection: Selection): boolean {
  return (
    leaf.id === 'tests' &&
    !selection.categories.includes('engineering-rules') &&
    selection.categories.includes('engineering-plugins') &&
    selection.rules === undefined
  );
}

const desiredScope = (leaf: Leaf, selection: Selection): Scope =>
  selection.scope !== 'project' &&
  (leaf.item.category === 'personal' ||
    leaf.item.kind === 'skill' ||
    leaf.item.kind === 'mcp' ||
    selection.global.includes(leaf.item.category) ||
    (selectedByLegacyPluginCategory(leaf, selection) &&
      selection.global.includes('engineering-plugins')))
    ? 'global'
    : 'project';

function defaultScope(leaf: Leaf, selection: Selection): Scope | undefined {
  const { item } = leaf;
  const unselected =
    (item.category === 'personal' && selection.scope === 'project') ||
    item.optIn ||
    (!selectedByLegacyPluginCategory(leaf, selection) &&
      item.category !== 'personal' &&
      (!selection.categories.includes(item.category) ||
        (leaf.rule && selection.rules && !selection.rules.includes(leaf.id)) ||
        (item.requires && !selection.categories.includes(item.requires))));
  if (unselected) return undefined;
  const wanted = desiredScope(leaf, selection);
  if (item.scopes.includes(wanted)) return wanted;
  if (wanted === 'project' && selection.scope !== 'project' && item.scopes.includes('global')) {
    return 'global';
  }
  const isNamedRule = Boolean(leaf.rule && selection.rules?.includes(leaf.id));
  if (wanted === 'global' && isNamedRule && item.scopes.includes('project')) return 'project';
  return undefined;
}

export function selectedAgents(selection: Selection, env: NodeJS.ProcessEnv): readonly Agent[] {
  const configs = chosenConfigDirs(selection.instances, env, selection.agents);
  const detected = [...new Set(configs.map(({ agent }) => agent))];
  return selection.agents ?? (detected.length ? detected : ['claude']);
}

export function placementChoices(
  selection: Selection,
  projectDir: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  personalDocument?: Item,
  readiness?: SelectionReadiness,
) {
  const agents = selectedAgents(selection, env);
  const configs = chosenConfigDirs(selection.instances, env, selection.agents).filter(({ agent }) =>
    agents.includes(agent),
  );
  const strictProject = selection.scope === 'project';
  const nativeClaude = agents.includes('claude');

  const project = { ...resolveTarget('project', projectDir, env), strictProject };
  const leaves: Leaf[] = [
    ...catalogLeaves,
    ...(selection.personal ?? []).map((item) => ({ id: item.id, item, label: item.label })),
    ...(personalDocument
      ? [{ id: PERSONAL_SECTION, item: personalDocument, label: personalDocument.label }]
      : []),
  ];

  const globalAgents = [...new Set(configs.map(({ agent }) => agent))];
  const exact = {
    global: selection.globalItems?.map(canonicalItemId),
    project: selection.projectItems?.map(canonicalItemId),
  };
  const otherScope = { global: 'project', project: 'global' } as const;

  function agentsAt({ item }: Leaf, scope: Scope, checkPlatform = true): readonly Agent[] {
    if ((checkPlatform && !supports(item, platform)) || !item.scopes.includes(scope)) return [];
    if (scope === 'global') {
      return strictProject ? [] : globalAgents.filter((agent) => agentsOf(item).includes(agent));
    }
    if (strictProject && item.kind === 'files' && item.bundledCommands?.length) return [];
    return agents.filter((agent) => availableProjectAgents(item).includes(agent));
  }

  function checkedFor(leaf: Leaf, scope: Scope): boolean {
    return (
      exact[scope]?.includes(leaf.id) ??
      (!exact[otherScope[scope]]?.includes(leaf.id) && defaultScope(leaf, selection) === scope)
    );
  }

  function rows(scope: Scope, includeAssigned = false) {
    const exclude = scope === 'project' ? exact.global : undefined;
    return leaves.flatMap((leaf) => {
      const consumers = agentsAt(leaf, scope);
      if (!consumers.length || (!includeAssigned && exclude?.includes(leaf.id))) return [];
      const group = RULE_GROUPS.find(({ categories }) =>
        (categories as readonly CategoryId[]).includes(leaf.item.category),
      );
      const prefix =
        group?.label ?? CATEGORIES.find(({ id }) => id === leaf.item.category)?.label ?? 'Personal';
      const hint = [
        leaf.hint
          ?.split(', ')
          .filter((part) => !PLACEMENT_HINT_PARTS.has(part))
          .join(', '),
        scope === 'project' &&
          leaf.item.kind === 'plugin' &&
          agents.includes('codex') &&
          agentsOf(leaf.item).includes('codex') &&
          'Codex supports user installs only',
      ]
        .filter(Boolean)
        .join('; ');
      return [
        {
          value: leaf.id,
          consumers,
          label: `${prefix}: ${leaf.label} [${consumers.map((agent) => AGENT_LABELS[agent]).join(', ')}]`,
          hint: hint || undefined,
          item: leaf.item,
          checked: checkedFor(leaf, scope),
        },
      ];
    });
  }

  function assertExactAvailable(): void {
    for (const scope of ['global', 'project'] as const) {
      for (const id of exact[scope] ?? []) {
        const leaf = leaves.find((leaf) => leaf.id === id);
        if (!leaf || !agentsAt(leaf, scope, false).length) {
          const reason =
            strictProject && id === 'git-worktrees' ? ' (wt and wt-clean go to ~/.local/bin)' : '';
          throw new Error(`Item ${id} is not available for ${scope} placement${reason}`);
        }
      }
    }
  }

  function reconciled() {
    const selected = new Map<string, Scope>();
    const explicit = new Set([...(exact.global ?? []), ...(exact.project ?? [])]);
    for (const scope of ['global', 'project'] as const) {
      for (const leaf of leaves) {
        if (checkedFor(leaf, scope) && agentsAt(leaf, scope).length) selected.set(leaf.id, scope);
      }
    }
    return reconcilePlacement(selected, {
      available: ({ id, scope }) => {
        const leaf = leaves.find((row) => row.id === id);
        return (
          leaf !== undefined &&
          agentsAt(leaf, scope).length > 0 &&
          (id !== 'agent-browser-runtime' ||
            exact.global === undefined ||
            exact.global.includes(id)) &&
          (!explicit.has(id) || selected.get(id) === scope)
        );
      },
      // These named choices bring their prerequisites unless those were explicitly sent elsewhere.
      requested: new Set([...explicit].filter((id) => id === 'ai-sdlc' || id === 'agent-browser')),
      readiness,
    });
  }

  function groupByItem(): Map<Item, Leaf[]> {
    const groups = new Map<Item, Leaf[]>();
    for (const leaf of leaves) {
      const parts = ITEMS.filter(({ partOf }) => partOf === leaf.item.id);
      // Install a covering plugin first so the file installer can keep its rule on failure.
      for (const item of leaf.id === 'tests' ? [...parts, leaf.item] : [leaf.item, ...parts]) {
        const group = groups.get(item);
        if (group) group.push(leaf);
        else groups.set(item, [leaf]);
      }
    }
    return groups;
  }

  function projectTargetFor(item: Item): Target {
    if (item.kind !== 'files' || !item.claudeMd?.length) return project;
    const sharedConsumer = agents.find(
      (agent) => agent !== 'claude' && agentsOf(item).includes(agent),
    );
    const shared = sharedConsumer !== undefined;
    let path = join(project.dir, 'CLAUDE.md');
    if (shared) path = join(projectDir, PROJECT_DOCUMENT);

    return {
      ...project,
      agent: nativeClaude ? 'claude' : (sharedConsumer ?? 'claude'),
      projectDocument: { path, shared, nativeClaude, agents },
    };
  }

  function projectTargets(item: Item): Target[] {
    if (item.kind === 'skill') {
      const supported = agents.filter((agent) => agentsOf(item).includes(agent));
      const shared = supported.filter((agent) => agent !== 'claude');
      return [
        ...(supported.includes('claude') ? [project] : []),
        ...(shared[0]
          ? [
              {
                ...project,
                agent: shared[0],
                dir: join(projectDir, '.agents'),
                name: shared.join(', '),
              },
            ]
          : []),
      ];
    }
    if (item.kind === 'mcp') {
      const paths = { claude: '.mcp.json', codex: '.codex/config.toml', omp: '.omp/mcp.json' };
      return agents
        .filter((agent) => agentsOf(item).includes(agent))
        .map((agent) => ({
          ...project,
          agent,
          name: agent,
          dir: join(projectDir, `.${agent}`),
          mcpConfig: join(projectDir, paths[agent]),
        }));
    }
    if (item.kind !== 'plugin' && !(item.kind === 'files' && item.hooks?.length))
      return [projectTargetFor(item)];
    return agents
      .filter((agent) => availableProjectAgents(item).includes(agent))
      .map((agent) => ({
        ...project,
        agent,
        dir: join(projectDir, `.${agent}`),
        name: agent,
      }));
  }

  function resolve(): PlannedItem[] {
    assertExactAvailable();
    const { selected } = reconciled();
    const checked = {
      global: new Set([...selected].filter(([, scope]) => scope === 'global').map(([id]) => id)),
      project: new Set([...selected].filter(([, scope]) => scope === 'project').map(([id]) => id)),
    };
    const catalogSkillsFor = (scope: Scope) =>
      new Set(
        catalogLeaves.flatMap(({ id, item }) =>
          item.kind === 'skill' && checked[scope].has(id) ? [item.skill] : [],
        ),
      );
    const catalogSkills = {
      global: catalogSkillsFor('global'),
      project: catalogSkillsFor('project'),
    };
    const planned: PlannedItem[] = [];
    for (const [parent, group] of groupByItem()) {
      for (const scope of ['global', 'project'] as const) {
        const first = group.find(({ id }) => checked[scope].has(id));
        if (!first) continue;
        if (
          parent.category === 'personal' &&
          parent.kind === 'skill' &&
          catalogSkills[scope].has(parent.skill)
        )
          continue;
        const item = narrowRuleItem(parent, checked[scope]) ?? parent;
        const required = requiredItems({ id: item.id, scope }, readiness);
        // The bundled rule only exists after expanding Firecrawl into installation steps.
        if (item.id === 'claude-no-web-fetch') required.push({ id: 'web-search-rule', scope });
        const targets =
          scope === 'global' ? globalTargets(item, configs, projectDir, env) : projectTargets(item);
        const commands = item.kind === 'files' ? (item.bundledCommands ?? []) : [];
        for (const [index, target] of targets.entries()) {
          planned.push({
            item,
            target,
            ...(required.length ? { requiredItems: required } : {}),
            forced:
              scope === 'global' &&
              exact.global === undefined &&
              desiredScope(first, selection) !== scope,
            ...(index === 0 && commands.length
              ? {
                  commandCopies: commands.map((from) => ({
                    from,
                    path: join(homeOf(env), '.local', 'bin', basename(from)),
                  })),
                }
              : {}),
          });
        }
      }
    }
    return planned;
  }

  const skippedPlatform = () => [
    ...new Set(
      leaves
        .filter(
          (leaf) =>
            !supports(leaf.item, platform) &&
            (['global', 'project'] as const).some(
              (scope) => checkedFor(leaf, scope) && agentsAt(leaf, scope, false).length,
            ),
        )
        .map(({ item }) => item),
    ),
  ];

  return {
    agents,
    configs,
    rows,
    resolve,
    skippedPlatform,
    skippedDependencies: () => reconciled().removed,
  };
}

export function resolveItems(
  selection: Selection,
  projectDir: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): PlannedItem[] {
  validatePlacement(selection, selection.personal);
  return placementChoices(selection, projectDir, env, platform).resolve();
}

export function consumersOf(item: Item, scope: Scope): readonly Agent[] {
  return scope === 'global' ? agentsOf(item) : availableProjectAgents(item);
}
