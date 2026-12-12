import { existsSync, lstatSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import * as p from '@clack/prompts';
import {
  answered,
  answerFiles,
  askLanguages,
  askModels,
  askOnePassword,
  type InterviewTopic,
} from './answers.ts';
import { ALL_AGENTS, CATEGORIES } from './catalog/catalog.ts';
import type { Agent, CategoryId, ClaudeMdSource, FilesItem, Item, Scope } from './catalog/types.ts';
import { sectionId, updateClaudeMd } from './claude-md.ts';
import {
  detectMachine,
  EMBEDDING_MODELS,
  type EmbeddingChoice,
  embeddingChoiceFor,
  type Machine,
  recommendModel,
  setModelCommand,
} from './embedding.ts';
import { removeInstallBackups, writeFileAtomic } from './fs.ts';
import { installItem, planItem } from './installers/index.ts';
import { STRICT_PROJECT_PLUGIN_HINT } from './installers/plugin.ts';
import { type Change, describeChange } from './installers/types.ts';
import { claudeInterviewer, type Interviewer, type InterviewUi, interview } from './interview.ts';
import { languageSection, parseLanguageAnswers } from './languages.ts';
import {
  type EffortLevel,
  type MainModel,
  type ModelAlias,
  type ModelAnswers,
  modelSettings,
  modelsInUse,
  parseModelAnswers,
} from './models.ts';
import { onePasswordSection, opFunctionsItem, parseOnePasswordAnswers } from './one-password.ts';
import { assertProjectWrites } from './project-boundary.ts';
import { PROJECT_IMPORT_SECTION, sharedProjectLayout } from './project-instructions.ts';
import {
  AGENT_LABELS,
  consumersOf,
  PERSONAL_SECTION,
  PLACEMENT_SCOPES,
  type PlacementOptions,
  type PlacementScope,
  type PlannedItem,
  placementChoices,
  type Selection,
  selectedAgents,
  validatePlacement,
} from './selection.ts';
import { mergeSettings } from './settings.ts';
import { type ConfigDir, globalTarget, isHomeDir, PAYLOAD_DIR, type Target } from './target.ts';

export interface ModelFlags {
  model?: MainModel;
  subagentModel?: ModelAlias;
  /** Applies to every model the choices use. */
  effort?: EffortLevel;
}

const MODELS_ITEM = 'claude-models';

const SCOPE_LABELS: Readonly<Record<PlacementScope, string>> = {
  project: 'This project only',
  'global-and-project': 'Global settings and this project',
};

export interface RunOptions extends PlacementOptions {
  interactive: boolean;
  dryRun: boolean;
  only?: readonly CategoryId[];
  rules?: readonly string[];
  global?: readonly CategoryId[];
  instances?: readonly string[];
  personal?: readonly Item[];
  /** zvec-grep model; recommended for this machine when omitted. */
  embedding?: string;
  /** Where the interviews keep their answers (`personal.md`, `languages.json` …); none are asked or added without it. */
  answersDir?: string;
  /** Topics to ask about again even when their answers exist. */
  reinterview?: readonly InterviewTopic[];
  /** Stands in for `claude -p` in both Claude interviews. */
  interviewer?: Interviewer;
  /** Model choices from flags, set over the saved ones without asking. */
  models?: ModelFlags;
  projectDir: string;
  env?: NodeJS.ProcessEnv;
  machine?: Machine;
}

const clackUi: InterviewUi = {
  ask: async (question, hint) =>
    answered(await p.text({ message: question, placeholder: hint, defaultValue: '' })),
  review: async (section) => {
    p.note(section, 'Your CLAUDE.md section');
    const action = answered(
      await p.select<'accept' | 'revise' | 'skip'>({
        message: 'Use this section?',
        options: [
          { value: 'accept', label: 'Yes, save it' },
          { value: 'revise', label: 'Change something' },
          { value: 'skip', label: 'Skip the personal section' },
        ],
      }),
    );
    if (action !== 'revise') return { action };
    return { action, feedback: answered(await p.text({ message: 'What should change?' })) };
  },
  thinking: async (work) => {
    const spin = p.spinner();
    spin.start('Claude is thinking');
    try {
      return await work;
    } finally {
      spin.stop('');
    }
  },
};

async function claudeSection(
  options: RunOptions,
  prompt: string,
  label: string,
): Promise<string | undefined> {
  try {
    return await interview(options.interviewer ?? claudeInterviewer(options.env, prompt), clackUi);
  } catch (error) {
    p.log.warn(`Skipped ${label}: ${messageOf(error)}`);
    return undefined;
  }
}

async function writePersonalSection(
  options: RunOptions,
  path: string,
  backups: Set<string>,
): Promise<void> {
  if (existsSync(path) && !options.reinterview?.includes('personal')) return;
  const section = await claudeSection(options, 'setup-ai/interview.md', 'the personal section');
  if (!section) return;
  await writeFileAtomic(path, `${section.trim()}\n`, undefined, backups);
  savedTo(path);
}

async function writeEvalsRules(options: RunOptions, path: string): Promise<void> {
  const wanted = answered(
    await p.confirm({
      message:
        'Write rules for running evals with Claude? For example separate accounts, which tokens to use, usage caps.',
    }),
  );
  if (!wanted) return;
  const section = await claudeSection(
    options,
    'setup-ai/evals-interview.md',
    'your rules for running evals',
  );
  if (section) await saveAnswer(path, `${section.trim()}\n`);
}

async function saveAnswer(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
  savedTo(path);
}

const savedTo = (path: string) =>
  p.log.success(`Saved to ${path}; keep it next to your profile to reuse it on other machines.`);

function saveJsonAnswer(path: string, value: unknown): Promise<void> {
  return saveAnswer(path, `${JSON.stringify(value, null, 2)}\n`);
}

type AnswerFiles = ReturnType<typeof answerFiles>;

/** The catalog fragment the plan installs globally for this CLAUDE.md section, if any. */
function plannedFragment(planned: readonly PlannedItem[], id: string): string | undefined {
  for (const { item, target } of planned) {
    if (item.kind !== 'files' || target.scope !== 'global') continue;
    const fragment = item.claudeMd?.find((source) => sectionId(source) === id);
    if (typeof fragment === 'string') return fragment;
  }
  return undefined;
}

/**
 * Asks for the answers the planned rules need that are missing or asked for again, then puts the
 * saved ones in place of those rules' catalog text. Answers for rules outside the plan stay unused.
 */
async function withAnswers(
  planned: PlannedItem[],
  options: RunOptions,
  files: AnswerFiles,
  configs: readonly ConfigDir[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Promise<PlannedItem[]> {
  const fragments = {
    evals: plannedFragment(planned, 'evals'),
    language: plannedFragment(planned, 'language'),
    onePassword: plannedFragment(planned, '1password'),
  };
  const shouldAsk = (topic: InterviewTopic) =>
    options.interactive &&
    !options.dryRun &&
    (!existsSync(files[topic]) || Boolean(options.reinterview?.includes(topic)));

  if (fragments.evals && shouldAsk('evals')) await writeEvalsRules(options, files.evals);
  if (fragments.language && shouldAsk('language')) {
    const languages = await askLanguages();
    if (languages) await saveJsonAnswer(files.language, languages);
  }
  if (fragments.onePassword && shouldAsk('1password')) {
    const onePassword = await askOnePassword();
    if (onePassword) await saveJsonAnswer(files['1password'], onePassword);
  }

  const sections: { id: string; text: string }[] = [];
  const extra: PlannedItem[] = [];
  if (fragments.evals && existsSync(files.evals)) {
    sections.push({ id: 'evals', text: (await readFile(files.evals, 'utf8')).trim() });
  }
  if (fragments.language && existsSync(files.language)) {
    const raw = await readFile(files.language, 'utf8');
    sections.push({
      id: 'language',
      text: languageSection(parseLanguageAnswers(raw, files.language)),
    });
  }
  if (fragments.onePassword && existsSync(files['1password'])) {
    const path = files['1password'];
    const answers = parseOnePasswordAnswers(await readFile(path, 'utf8'), path);
    const base = await readFile(new URL(fragments.onePassword, PAYLOAD_DIR), 'utf8');
    sections.push({ id: '1password', text: onePasswordSection(base, answers) });
    const functions = opFunctionsItem(answers, env, platform);
    const strictProject = planned.some(({ target }) => target.strictProject);
    if (functions && configs[0] && !strictProject) {
      extra.push({
        item: functions,
        target: globalTarget(configs[0], options.projectDir),
        forced: false,
      });
    } else if (answers.serviceAccounts.length > 0) {
      p.log.warn(
        strictProject
          ? 'A project-only install writes nothing outside the project, so it skips the 1Password commands.'
          : 'Your shell is neither zsh nor bash, so setup-ai cannot add the 1Password commands; source them yourself.',
      );
    }
  }
  return [...withSections(planned, sections), ...extra];
}

/**
 * Each globally planned rule with the user's own text in place of the catalog fragment with the
 * same id. Project targets keep the catalog text: a project's CLAUDE.md is committed and shared.
 */
function withSections(
  planned: readonly PlannedItem[],
  sections: readonly { id: string; text: string }[],
): PlannedItem[] {
  if (sections.length === 0) return [...planned];
  const replace = (source: ClaudeMdSource) =>
    sections.find(({ id }) => id === sectionId(source)) ?? source;
  // One new item per old one, since the install loop groups an item's targets by identity.
  const replaced = new Map<Item, Item>();
  return planned.map((entry) => {
    const { item } = entry;
    if (item.kind !== 'files' || !item.claudeMd || entry.target.scope !== 'global') return entry;
    let next = replaced.get(item);
    if (!next) {
      next = { ...item, claudeMd: item.claudeMd.map(replace) };
      replaced.set(item, next);
    }
    return { ...entry, item: next };
  });
}

/** The planned model settings with the user's choices added, asked for when none are saved. */
async function withModelSettings(
  planned: PlannedItem[],
  options: RunOptions,
  path: string,
): Promise<PlannedItem[]> {
  const entry = planned.find(
    ({ item, target }) => item.id === MODELS_ITEM && target.scope === 'global',
  );
  if (entry?.item.kind !== 'files') {
    if (options.models) {
      p.log.warn(
        `--model, --subagent-model and --effort set the ${MODELS_ITEM} item, which is not planned. It installs globally only: add claude-settings to --only, or ${MODELS_ITEM} to --global-items.`,
      );
    }
    return planned;
  }
  const answers = await modelAnswers(options, path);
  const settings = answers && modelSettings(answers);
  if (!settings || Object.keys(settings).length === 0) return planned;

  const { item } = entry;
  const next: FilesItem = {
    ...item,
    settings: mergeSettings({ ...item.settings }, { values: settings }),
  };
  return planned.map((planEntry) =>
    planEntry.item === item ? { ...planEntry, item: next } : planEntry,
  );
}

async function modelAnswers(options: RunOptions, path: string): Promise<ModelAnswers | undefined> {
  const saved = existsSync(path)
    ? parseModelAnswers(await readFile(path, 'utf8'), path)
    : undefined;
  if (options.models) return withModelFlags(saved ?? {}, options.models);

  const ask =
    options.interactive &&
    !options.dryRun &&
    (!saved || Boolean(options.reinterview?.includes('models')));
  if (!ask) return saved;
  const answers = await askModels();
  await saveJsonAnswer(path, answers);
  return answers;
}

function withModelFlags(saved: ModelAnswers, flags: ModelFlags): ModelAnswers {
  const chosen: ModelAnswers = {
    ...saved,
    ...(flags.model ? { model: flags.model } : {}),
    ...(flags.subagentModel ? { subagentModel: flags.subagentModel } : {}),
  };
  const { effort } = flags;
  if (!effort) return chosen;
  const models = modelsInUse(chosen);
  if (models.length === 0) {
    p.log.warn(
      '--effort applies to the main and subagent models; choose one with --model or --subagent-model.',
    );
  }
  const flagged = Object.fromEntries(models.map((alias) => [alias, effort]));
  return { ...chosen, effort: { ...chosen.effort, ...flagged } };
}

function personalSection(path: string): FilesItem {
  return {
    kind: 'files',
    id: PERSONAL_SECTION,
    category: 'personal',
    label: 'Your personal CLAUDE.md section',
    scopes: ['global'],
    agents: ALL_AGENTS,
    files: [],
    claudeMd: [path],
  };
}

async function chooseEmbedding(options: RunOptions, machine: Machine): Promise<EmbeddingChoice> {
  if (options.embedding) {
    return embeddingChoiceFor(options.embedding, machine);
  }
  if (!options.interactive) {
    // Assumes non-English text, so a quiet run never picks an English-only model on a roomy machine.
    const recommended = recommendModel(machine, true);
    p.log.info(`zvec-grep model: ${recommended.model} (${recommended.why})`);
    return recommended;
  }
  const multilingual = answered(
    await p.confirm({
      message: 'Do your repositories hold non-English text (comments, docs, identifiers)?',
    }),
  );
  const recommended = recommendModel(machine, multilingual);
  const model = answered(
    await p.select<string>({
      message: `Which embedding model should zvec-grep use? Recommended: ${recommended.model}, because ${recommended.why}.`,
      options: EMBEDDING_MODELS.map(({ model, hint }) => ({
        value: model,
        label: model === recommended.model ? `${model} (recommended)` : model,
        hint,
      })),
      initialValue: recommended.model,
    }),
  );
  return embeddingChoiceFor(model, machine);
}

const DEFAULT_CATEGORIES: readonly CategoryId[] = CATEGORIES.filter((c) => !c.optIn).map(
  (c) => c.id,
);
const RECOMMENDED_GLOBAL: readonly CategoryId[] = CATEGORIES.filter(
  (c) => c.recommendedScope === 'global',
).map((c) => c.id);

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function ask(
  selection: Selection,
  options: RunOptions,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  personalDocument: Item | undefined,
  personalExists: boolean,
): Promise<Selection> {
  const agents = answered(
    await p.multiselect<Agent>({
      message: 'Which agents are you setting up?',
      options: ALL_AGENTS.map((value) => ({ value, label: AGENT_LABELS[value] })),
      initialValues: [...selectedAgents(selection, env)],
      required: true,
    }),
  );
  const scope = answered(
    await p.select<PlacementScope>({
      message: 'Where should Setup AI install?',
      options: PLACEMENT_SCOPES.map((value) => ({ value, label: SCOPE_LABELS[value] })),
      initialValue: selection.scope ?? 'global-and-project',
    }),
  );

  let answers: Selection = { ...selection, agents, scope };
  const choices = () =>
    placementChoices(answers, options.projectDir, env, platform, personalDocument);
  if (scope === 'global-and-project') {
    const { configs } = choices();
    const claude = configs.filter(({ agent }) => agent === 'claude');
    if (claude.length > 1) {
      const instances = answered(
        await p.multiselect<string>({
          message: 'Which Claude Code config dirs should get the global items?',
          options: claude.map(({ name, dir }) => ({ value: name, label: name, hint: dir })),
          initialValues: claude.map(({ name }) => name),
          required: false,
        }),
      );
      answers = {
        ...answers,
        instances: [
          ...instances,
          ...configs.filter(({ agent }) => agent !== 'claude').map(({ name }) => name),
        ],
      };
    }
  }

  async function pick(scope: Scope): Promise<string[]> {
    const rows = choices().rows(scope);
    if (!rows.length) return [];
    const strictPluginHint = (item: Item) =>
      scope === 'project' &&
      answers.scope === 'project' &&
      item.kind === 'plugin' &&
      STRICT_PROJECT_PLUGIN_HINT;
    const preselected = ({ checked, value }: (typeof rows)[number]) =>
      checked &&
      (value !== PERSONAL_SECTION || personalExists || selection.globalItems?.includes(value));
    return answered(
      await p.multiselect<string>({
        message:
          scope === 'global'
            ? 'What should be installed globally?'
            : 'What should be set up in this project?',
        options: rows.map(({ value, label, hint, item }) => ({
          value,
          label,
          hint: [hint, strictPluginHint(item)].filter(Boolean).join('; ') || undefined,
        })),
        initialValues: rows.filter(preselected).map(({ value }) => value),
        required: false,
      }),
    );
  }

  answers = { ...answers, globalItems: scope === 'project' ? [] : await pick('global') };
  return { ...answers, projectItems: await pick('project') };
}

function shortener(projectDir: string): (path: string) => string {
  const home = homedir();
  return (path) => {
    if (path.startsWith(projectDir + sep)) return `.${path.slice(projectDir.length)}`;
    if (path.startsWith(home + sep)) return `~${path.slice(home.length)}`;
    return path;
  };
}

const targetLabel = (target: Target) =>
  target.name ? `${target.scope}: ${target.name}` : target.scope;

function plannedChanges({ item, target, commandCopies }: PlannedItem, platform: NodeJS.Platform) {
  const copies: Change[] = (commandCopies ?? []).map(({ path }) => ({ type: 'write-file', path }));
  return [...copies, ...planItem(item, target, platform)];
}

async function choosePlacement(options: RunOptions, env: NodeJS.ProcessEnv, machine: Machine) {
  const personalPath = options.answersDir && answerFiles(options.answersDir).personal;
  const personalExists = Boolean(personalPath && existsSync(personalPath));
  const canOfferPersonal = personalExists || (options.interactive && !options.dryRun);
  const personalDocument =
    personalPath && canOfferPersonal ? personalSection(personalPath) : undefined;
  let selection: Selection = {
    ...options,
    categories: options.only ?? DEFAULT_CATEGORIES,
    global: options.global ?? RECOMMENDED_GLOBAL,
  };
  validatePlacement(selection, selection.personal);
  if (options.interactive) {
    selection = await ask(
      selection,
      options,
      env,
      machine.platform,
      personalDocument,
      personalExists,
    );
  }
  return placementChoices(selection, options.projectDir, env, machine.platform, personalDocument);
}

type CommandCopy = NonNullable<PlannedItem['commandCopies']>[number];

async function installBundledCommands(
  [required, ...extras]: readonly CommandCopy[],
  backups: Set<string>,
): Promise<void> {
  if (!required) return;
  if (await isUnmanagedCommand(required.path)) {
    throw new Error(`Not overwriting an unmanaged command at ${required.path}`);
  }
  await writeBundledCommand(required, backups);

  for (const extra of extras) {
    if (await isUnmanagedCommand(extra.path)) {
      p.log.warn(`Skipped ${basename(extra.path)}: keeping your own command at ${extra.path}`);
    } else {
      await writeBundledCommand(extra, backups);
    }
  }
}

async function isUnmanagedCommand(path: string): Promise<boolean> {
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (!existing) return false;
  const managedMarker = `\n# Managed by setup-ai: ${basename(path)}\n`;
  return !existing.isFile() || !isManagedBy(await readFile(path, 'utf8'), managedMarker);
}

async function writeBundledCommand(
  { from, path }: CommandCopy,
  backups: Set<string>,
): Promise<void> {
  const content = await readFile(new URL(from, PAYLOAD_DIR));
  const result = await writeFileAtomic(path, content, 0o755, backups);
  p.log.message(`${result}: ${path}`);
}

function isManagedBy(content: string, marker: string): boolean {
  const shebangEnd = content.indexOf('\n');
  return content.startsWith('#!') && content.startsWith(marker, shebangEnd);
}

function prepareSharedProject(planned: PlannedItem[]): string | undefined {
  const first = planned.find(({ target }) => target.projectDocument?.shared);
  if (!first?.target.projectDocument) return undefined;
  const { document, importPath } = sharedProjectLayout(first.target.projectDocument.path);
  for (const { target } of planned) {
    if (target.projectDocument?.shared) target.projectDocument.path = document;
  }
  return importPath;
}

function preflightWrites(
  planned: readonly PlannedItem[],
  projectDir: string,
  platform: NodeJS.Platform,
): void {
  if (!planned.some(({ target }) => target.strictProject)) return;
  const paths = planned.flatMap((entry) =>
    plannedChanges(entry, platform).map((change) => {
      if ('path' in change) return change.path;
      throw new Error(`Not a project-local write: ${describeChange(change)}`);
    }),
  );
  assertProjectWrites(projectDir, paths);
}

async function attachEmbedding(
  planned: PlannedItem[],
  options: RunOptions,
  machine: Machine,
): Promise<void> {
  for (const entry of planned) {
    if (
      entry.item.id === 'zvec-grep' &&
      entry.item.kind === 'installer' &&
      entry.target.scope === 'global'
    ) {
      const embedding = await chooseEmbedding(options, machine);
      entry.item = {
        ...entry.item,
        postInstall: [...(entry.item.postInstall ?? []), setModelCommand(embedding)],
      };
    }
  }
}

function planSummary(
  planned: readonly PlannedItem[],
  agents: readonly Agent[],
  projectDir: string,
  platform: NodeJS.Platform,
  importPath?: string,
): string {
  const shorten = shortener(projectDir);
  let showImport = importPath !== undefined;
  return planned
    .map((entry) => {
      const { item, target, forced } = entry;
      const claudeOnly =
        target.scope === 'project' &&
        agents.length > 1 &&
        consumersOf(item, 'project').length === 1;
      const scope = [
        targetLabel(target),
        forced && 'the only scope it supports',
        claudeOnly && 'Claude Code only',
      ]
        .filter(Boolean)
        .join(', ');
      const changes = plannedChanges(entry, platform);
      if (showImport && importPath && target.projectDocument?.shared) {
        const change: Change = {
          type: 'compose-claude-md',
          path: importPath,
          sections: [PROJECT_IMPORT_SECTION.body],
        };
        changes.splice(entry.commandCopies?.length ?? 0, 0, change);
        showImport = false;
      }
      const lines = changes.map((change) => `    ${describeChange(change, shorten)}`);
      return [`${item.label} (${scope})`, ...lines].join('\n');
    })
    .join('\n');
}

function logAgentSkips(planned: readonly PlannedItem[], agents: readonly Agent[]): void {
  for (const agent of agents) {
    const skipped = [
      ...new Set(
        planned
          .filter(({ item, target }) => !consumersOf(item, target.scope).includes(agent))
          .map(({ item }) => item.id),
      ),
    ];
    if (skipped.length) p.log.info(`Not set up for ${agent}: ${skipped.join(', ')}`);
  }
}

export async function run(options: RunOptions): Promise<PlannedItem[]> {
  p.intro('setup-ai');

  const env = options.env ?? process.env;
  const machine = options.machine ?? detectMachine();
  const platform = machine.platform;
  const placement = await choosePlacement(options, env, machine);
  let planned = placement.resolve();
  for (const item of placement.skippedPlatform()) {
    p.log.info(`Skipped on ${platform}: ${item.label} (${item.platforms?.join(', ')} only)`);
  }
  if (planned.length === 0) {
    p.outro('Nothing to set up.');
    return planned;
  }
  // Here ./.claude is ~/.claude, and project hooks there point at $CLAUDE_PROJECT_DIR, which breaks in every other project.
  const projectCategories = [
    ...new Set(
      planned.filter(({ target }) => target.scope === 'project').map(({ item }) => item.category),
    ),
  ];
  if (projectCategories.length > 0 && isHomeDir(options.projectDir, env)) {
    const globalAdvice =
      options.scope === 'project' || options.projectItems
        ? ''
        : `, or install them globally: --global ${projectCategories.join(',')}`;
    p.cancel(
      `Project items cannot go to your home directory. Run setup-ai from a project${globalAdvice}`,
    );
    process.exitCode = 1;
    return [];
  }
  let importPath: string | undefined;
  try {
    importPath = prepareSharedProject(planned);
  } catch (error) {
    if (planned.some(({ target }) => target.strictProject)) throw error;
    p.log.info(`Skipping shared project instructions: ${messageOf(error)}`);
    planned = planned.filter(({ target }) => !target.projectDocument?.shared);
    if (!planned.length) {
      p.outro('Nothing else to set up.');
      return planned;
    }
  }
  const files = options.answersDir && answerFiles(options.answersDir);
  if (files) {
    planned = await withAnswers(planned, options, files, placement.configs, env, platform);
    planned = await withModelSettings(planned, options, files.models);
  }
  preflightWrites(planned, options.projectDir, platform);
  await attachEmbedding(planned, options, machine);
  p.note(planSummary(planned, placement.agents, options.projectDir, platform, importPath), 'Plan');
  logAgentSkips(planned, placement.agents);
  if (options.dryRun) {
    p.outro('Dry run: nothing was written.');
    return planned;
  }
  if (options.interactive && !answered(await p.confirm({ message: 'Install?' }))) {
    p.cancel('Nothing was installed.');
    return planned;
  }

  const backups = new Set<string>();
  if (options.interactive && files && planned.some(({ item }) => item.id === PERSONAL_SECTION)) {
    await writePersonalSection(options, files.personal, backups);
    if (!existsSync(files.personal)) {
      planned = planned.filter(({ item }) => item.id !== PERSONAL_SECTION);
    }
  }

  const abort = new AbortController();
  const onSigint = () => abort.abort();
  process.once('SIGINT', onSigint);

  const failed: string[] = [];
  let blockedByCommand: Item | undefined;
  for (const [index, { item, target, commandCopies }] of planned.entries()) {
    if (abort.signal.aborted) break;
    if (item === blockedByCommand) continue;
    const title = `${item.label} (${targetLabel(target)})`;
    // The plan keeps each item's targets adjacent and gives them the same item object.
    if (planned[index - 1]?.item !== item) {
      p.log.step(planned[index + 1]?.item === item ? `${item.label} (${target.scope})` : title);
    }
    if (commandCopies) {
      try {
        await installBundledCommands(commandCopies, backups);
      } catch (error) {
        blockedByCommand = item;
        failed.push(title);
        p.log.error(`${title}: ${messageOf(error)}`);
        continue;
      }
    }
    try {
      if (importPath && target.projectDocument?.shared) {
        await updateClaudeMd(importPath, [PROJECT_IMPORT_SECTION], backups);
        importPath = undefined;
      }
      await installItem(
        item,
        target,
        {
          log: (line) => p.log.message(stripVTControlCharacters(line)),
          interactive: options.interactive,
          signal: abort.signal,
          backups,
        },
        platform,
      );
    } catch (error) {
      failed.push(title);
      p.log.error(`${title}: ${messageOf(error)}`);
    }
  }
  process.off('SIGINT', onSigint);

  if (abort.signal.aborted) {
    p.cancel('Interrupted; files already written are complete, the rest was skipped.');
    process.exit(130);
  }
  if (failed.length > 0) {
    process.exitCode = 1;
    p.outro(`Done with errors in: ${failed.join(', ')}`);
    return planned;
  }
  const leftovers = await removeInstallBackups(backups);
  for (const { path, error } of leftovers) {
    p.log.error(`Could not remove backup ${path}: ${messageOf(error)}`);
  }
  if (leftovers.length > 0) {
    process.exitCode = 1;
    p.outro('Installed, but could not remove some backups.');
  } else {
    p.outro('Done.');
  }
  return planned;
}
