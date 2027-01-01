import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { ITEMS } from '../catalog/catalog.ts';
import type { Agent, ClaudeMdSource, FilesItem, HookSpec } from '../catalog/types.ts';
import { type Section, sectionId, updateClaudeMd } from '../claude-md.ts';
import { evalSection } from '../evals.ts';
import { readIfExists, writeFileAtomic } from '../fs.ts';
import { type ResolvedHook, type SettingsPatch, updateSettingsFile } from '../settings.ts';
import { PAYLOAD_DIR, type Target } from '../target.ts';
import { t } from '../ui/locale.ts';
import { logWrite } from './messages.ts';
import type { Change, InstallContext, Installer } from './types.ts';

/** Global paths are absolute so they work for any `CLAUDE_CONFIG_DIR`; project paths stay portable. */
export function scriptPath(script: string, target: Target): string {
  if (target.scope === 'project' && target.agent === 'omp') return `"$OMP_HOOK_DIR"/${script}`;
  // Codex sets cwd to the session directory, which can be below the Git root.
  if (target.scope === 'project' && target.agent === 'codex') {
    const project = fromGitRoot(target.projectDir);
    return `"$(git rev-parse --show-toplevel 2>/dev/null || pwd)/${project}.codex/${script}"`;
  }
  return target.scope === 'global'
    ? `"${join(target.dir, script)}"`
    : `"$CLAUDE_PROJECT_DIR"/.claude/${script}`;
}

/** The project's path below its Git root with a trailing slash, escaped for double quotes in a shell. */
function fromGitRoot(projectDir: string): string {
  const project = existsSync(projectDir) ? realpathSync(projectDir) : projectDir;
  let root = project;
  while (!existsSync(join(root, '.git'))) {
    if (dirname(root) === root) return '';
    root = dirname(root);
  }
  if (root === project) return '';
  const path = relative(root, project).split(sep).join('/');
  return `${path.replace(/["$`\\]/g, '\\$&')}/`;
}

function resolveHook(hook: HookSpec, target: Target): ResolvedHook {
  const path = scriptPath(hook.script, target);
  return {
    event: hook.event,
    matcher: hook.matcher,
    command: hook.run ? `${hook.run} ${path}` : path,
    timeout: hook.timeout,
    replaces: hook.replaces,
  };
}

/** Codex reads Claude's hook format from its own file; oh-my-pi gets it through the adapter. */
const LAYOUT: Readonly<Record<Agent, { instructions: string; hooks: string }>> = {
  claude: { instructions: 'CLAUDE.md', hooks: 'settings.json' },
  codex: { instructions: 'AGENTS.md', hooks: 'hooks.json' },
  omp: { instructions: 'AGENTS.md', hooks: 'claude-hooks.json' },
};

const OMP_ADAPTER = { from: 'omp/claude-hooks.ts', to: 'hooks/pre/claude-hooks.ts' };

type SharedProjectTarget = Target & { projectDocument: NonNullable<Target['projectDocument']> };

const sharesProjectDocument = (target: Target): target is SharedProjectTarget =>
  target.scope === 'project' && Boolean(target.projectDocument?.shared);

const instructionsPath = (target: Target): string =>
  target.projectDocument?.path ?? join(target.dir, LAYOUT[target.agent].instructions);

function settingsPatch(item: FilesItem, target: Target): SettingsPatch | undefined {
  if (
    target.scope === 'project' &&
    target.projectDocument &&
    !target.projectDocument.nativeClaude
  ) {
    return undefined;
  }
  const statusLine = target.agent === 'claude' ? item.statusLine : undefined;
  const values = target.agent === 'claude' ? item.settings : undefined;
  if (!item.hooks?.length && !statusLine && !values) return undefined;
  return {
    // Codex also matches Edit and Write for apply_patch, whose input the secret hook handles.
    hooks: item.hooks?.map((hook) => resolveHook(hook, target)),
    statusLine: statusLine && scriptPath(statusLine.script, target),
    values,
  };
}

/** `env.NAME` for each variable, so the plan names what changes without listing whole objects. */
function settingKeys(settings: Readonly<Record<string, unknown>>): string[] {
  return Object.entries(settings).flatMap(([key, value]) =>
    key === 'env' && value && typeof value === 'object'
      ? Object.keys(value).map((name) => `env.${name}`)
      : [key],
  );
}

interface Copy {
  from: string;
  path: string;
  executable: boolean;
}

const isRule = (file: string) => file.startsWith('rules/');

/**
 * Other agents have no use for Claude's styles or status line. They get hook scripts in their
 * own dir and rules in `~/.agents/rules`, or `<project>/.agents/rules` for a shared project
 * document, which oh-my-pi loads and Codex is pointed to.
 */
function copies(item: FilesItem, target: Target, successfulPlugins?: ReadonlySet<string>): Copy[] {
  const copy = (from: string, dir: string, to = from): Copy => ({
    from,
    path: join(dir, to),
    executable: isExecutable(to),
  });
  const claudeFiles = item.files.filter(
    (file) =>
      !item.coveredByPlugin?.some(
        ({ file: covered, plugin }) => covered === file && successfulPlugins?.has(plugin),
      ),
  );
  if (sharesProjectDocument(target)) {
    const list = target.projectDocument.nativeClaude
      ? claudeFiles.map((file) => copy(file, target.dir))
      : [];
    list.push(
      ...item.files.filter(isRule).map((file) => copy(file, join(target.projectDir, '.agents'))),
    );
    return list;
  }
  if (target.agent === 'claude') return claudeFiles.map((file) => copy(file, target.dir));

  const scripts = new Set((item.hooks ?? []).map((hook) => hook.script));
  const list = item.files.filter((file) => scripts.has(file)).map((file) => copy(file, target.dir));
  const { agentsDir } = target;
  if (agentsDir) list.push(...item.files.filter(isRule).map((file) => copy(file, agentsDir)));
  if (target.agent === 'omp' && scripts.size > 0) {
    list.push(copy(OMP_ADAPTER.from, target.dir, OMP_ADAPTER.to));
  }
  return list;
}

function isExecutable(file: string): boolean {
  return file.startsWith('hooks/') || file.endsWith('.sh');
}

/**
 * Codex has no rules of its own, so AGENTS.md lists them: a shared project document under one
 * fixed section, a Codex dir under a section named after the item.
 */
function rulesIndexId(item: FilesItem, target: Target): string | undefined {
  if (sharesProjectDocument(target) && item.files.some(isRule)) {
    return 'engineering-rules-index';
  }
  const indexed = target.agent === 'codex' && target.agentsDir && item.files.some(isRule);
  const section = item.id === 'tests' ? 'engineering-rules' : item.id;
  return indexed ? `${section}-index` : undefined;
}

async function rulesIndex(item: FilesItem, agentsDir: string, id: string): Promise<Section> {
  const selected = await Promise.all(
    item.files.filter(isRule).map(async (rule) => {
      const text = await readFile(new URL(rule, PAYLOAD_DIR), 'utf8');
      const description = /^description: '(.+)'$/m.exec(text)?.[1];
      const path = join(agentsDir, rule);
      return [path, `- \`${path}\`${description ? ` — ${description}` : ''}`] as const;
    }),
  );
  const orderedFiles = ITEMS.flatMap((candidate) =>
    candidate.kind === 'files' &&
    (candidate.id === item.id ||
      (id === 'engineering-rules-index' && candidate.category === 'engineering-rules'))
      ? candidate.files.filter(isRule)
      : [],
  );
  const order = orderedFiles.length ? orderedFiles : item.files.filter(isRule);
  return {
    id,
    body: (previous) => mergeRuleIndex(previous, selected, order, agentsDir),
  };
}

function mergeRuleIndex(
  previous: string | undefined,
  selected: readonly (readonly [path: string, line: string])[],
  order: readonly string[],
  agentsDir: string,
): string {
  const entries = new Map<string, string>();
  for (const line of previous?.split('\n') ?? []) {
    const path = /^- `([^`]+)`/.exec(line)?.[1];
    if (path) entries.set(path, line);
  }
  for (const [path, line] of selected) entries.set(path, line);
  const lines: string[] = [];
  for (const rule of order) {
    const path = join(agentsDir, rule);
    const line = entries.get(path);
    if (line) {
      lines.push(line);
      entries.delete(path);
    }
  }
  lines.push(...entries.values());
  const intro = 'These rules live outside this file. Read each one before the work it names:';
  return `## Rules for the files you edit\n\n${intro}\n\n${lines.join('\n')}`;
}

function sectionIds(item: FilesItem, target: Target): string[] {
  const index = rulesIndexId(item, target);
  return [...(item.claudeMd ?? []).map(sectionId), ...(index ? [index] : [])];
}

async function sectionBody(source: ClaudeMdSource, target: Target): Promise<string> {
  if (typeof source !== 'string') return source.text;
  const agents = target.projectDocument?.agents ?? [target.agent];
  if (source === 'claude-md/evals.md') return evalSection(agents);
  if (source === 'claude-md/tool-hygiene.md') {
    const fragments = [source, ...agents.map((agent) => `claude-md/tool-hygiene-${agent}.md`)];
    return (
      await Promise.all(
        fragments.map((fragment) => readFile(new URL(fragment, PAYLOAD_DIR), 'utf8')),
      )
    ).join('\n');
  }
  // Absolute paths are the user's own sections, saved from their answers.
  return readFile(isAbsolute(source) ? source : new URL(source, PAYLOAD_DIR), 'utf8');
}

const opCommandsPath = (target: Target) =>
  join(target.projectDir, '.agents', '1password-commands.json');

/** Keeps the names already guarded: dropping one would leave that wrapper unprotected. */
async function guardedOpCommands(path: string, added: readonly string[]): Promise<string[]> {
  const raw = await readIfExists(path);
  if (!raw) return [...added];
  let saved: unknown;
  try {
    saved = JSON.parse(raw.toString('utf8'));
  } catch (error) {
    throw new Error(`${path} is not valid JSON; fix it and run again`, { cause: error });
  }
  if (!Array.isArray(saved)) throw new Error(`${path} must hold a list of command names`);
  return [...new Set([...saved, ...added])];
}

export class FileInstaller implements Installer<FilesItem> {
  plan(item: FilesItem, target: Target): Change[] {
    const layout = LAYOUT[target.agent];
    const changes: Change[] = copies(item, target).map(({ path }) => ({
      type: 'write-file',
      path,
    }));
    for (const dir of item.directories ?? [])
      changes.push({ type: 'mkdir', path: join(target.projectDir, dir) });
    if (item.projectOpCommands) changes.push({ type: 'write-file', path: opCommandsPath(target) });
    const sections = sectionIds(item, target);
    if (sections.length) {
      changes.push({
        type: 'compose-claude-md',
        path: instructionsPath(target),
        sections,
      });
    }
    const patch = settingsPatch(item, target);
    if (patch) {
      const entries = (item.hooks ?? []).map(
        (hook) => `${hook.event}${hook.matcher ? `(${hook.matcher})` : ''} → ${hook.script}`,
      );
      if (patch.statusLine) entries.push(`statusLine → ${item.statusLine?.script}`);
      if (patch.values) entries.push(...settingKeys(patch.values));
      changes.push({ type: 'merge-settings', path: join(target.dir, layout.hooks), entries });
    }
    return changes;
  }

  async install(
    item: FilesItem,
    target: Target,
    { log, backups, successfulPlugins }: InstallContext,
  ): Promise<void> {
    const layout = LAYOUT[target.agent];
    for (const dir of item.directories ?? []) {
      const path = join(target.projectDir, dir);
      if (await mkdir(path, { recursive: true })) logWrite(log, 'created', path);
    }
    for (const { from, path, executable } of copies(item, target, successfulPlugins)) {
      const content = await readFile(new URL(from, PAYLOAD_DIR));
      const result = await writeFileAtomic(path, content, executable ? 0o755 : undefined, backups);
      logWrite(log, result, path);
    }

    if (item.projectOpCommands) {
      const path = opCommandsPath(target);
      logWrite(
        log,
        await writeFileAtomic(
          path,
          `${JSON.stringify(await guardedOpCommands(path, item.projectOpCommands))}\n`,
          undefined,
          backups,
        ),
        path,
      );
    }
    const indexId = rulesIndexId(item, target);
    if (item.claudeMd?.length || indexId) {
      const sections = await Promise.all(
        (item.claudeMd ?? []).map(
          async (source): Promise<Section> => ({
            id: sectionId(source),
            body: await sectionBody(source, target),
          }),
        ),
      );
      const indexDir = sharesProjectDocument(target) ? '.agents' : target.agentsDir;
      if (indexId && indexDir) {
        sections.push(await rulesIndex(item, indexDir, indexId));
      }
      const path = instructionsPath(target);
      logWrite(log, await updateClaudeMd(path, sections, backups), path);
    }

    const patch = settingsPatch(item, target);
    if (patch) {
      const path = join(target.dir, layout.hooks);
      const result = await updateSettingsFile(path, patch, backups);
      logWrite(log, result, path);
      if (target.agent === 'codex' && result !== 'unchanged') {
        log(
          t(
            'Zatwierdź nowe i zmienione hooki w /hooks w Codexie.',
            'Codex runs new or changed hooks only after you trust them in /hooks',
          ),
          'info',
        );
      }
    }
  }
}
