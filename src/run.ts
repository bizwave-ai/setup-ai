import { existsSync, lstatSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import * as p from '@clack/prompts';
import {
  answered,
  answerFiles,
  askLanguages,
  askOnePassword,
  type InterviewTopic,
} from './answers.ts';
import { ALL_AGENTS, CATEGORIES, RULE_CHOICES, RULE_GROUPS } from './catalog/catalog.ts';
import type { CategoryId, FilesItem, Item } from './catalog/types.ts';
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
import { describeChange } from './installers/types.ts';
import { claudeInterviewer, type Interviewer, type InterviewUi, interview } from './interview.ts';
import { languageSection, parseLanguageAnswers } from './languages.ts';
import { onePasswordSection, opFunctionsItem, parseOnePasswordAnswers } from './one-password.ts';
import {
  chosenConfigDirs,
  itemsNotFor,
  type PlannedItem,
  resolveItems,
  type Selection,
  scopeChoices,
  selectedFragment,
  selectsSection,
  unsupportedItems,
} from './selection.ts';
import { findConfigDirs, isHomeDir, PAYLOAD_DIR, type Target } from './target.ts';

export interface RunOptions {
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

/** The sections Claude writes with the user, from a prompt in `payload/setup-ai/`. */
const CLAUDE_INTERVIEWS = {
  personal: {
    id: 'personal-section',
    label: 'Your personal CLAUDE.md section',
    question: 'Write a personal CLAUDE.md section with Claude? It asks a few questions about you.',
    prompt: 'setup-ai/interview.md',
  },
  evals: {
    label: 'Your rules for running evals',
    question:
      'Write rules for running evals with Claude? For example separate accounts, which tokens to use, usage caps.',
    prompt: 'setup-ai/evals-interview.md',
  },
} as const;

async function offerInterview(
  options: RunOptions,
  path: string,
  { label, question, prompt }: (typeof CLAUDE_INTERVIEWS)[keyof typeof CLAUDE_INTERVIEWS],
): Promise<void> {
  if (!answered(await p.confirm({ message: question }))) return;
  let section: string | undefined;
  try {
    section = await interview(
      options.interviewer ?? claudeInterviewer(options.env, prompt),
      clackUi,
    );
  } catch (error) {
    p.log.warn(`Skipped ${label.toLowerCase()}: ${messageOf(error)}`);
    return;
  }
  if (section) await saveAnswer(path, `${section.trim()}\n`);
}

async function saveAnswer(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
  p.log.success(`Saved to ${path}; keep it next to your profile to reuse it on other machines.`);
}

function saveJsonAnswer(path: string, value: unknown): Promise<void> {
  return saveAnswer(path, `${JSON.stringify(value, null, 2)}\n`);
}

function sectionItem(id: string, label: string, path: string): FilesItem {
  return {
    kind: 'files',
    id,
    category: 'personal',
    label,
    scopes: ['global'],
    agents: ALL_AGENTS,
    files: [],
    claudeMd: [path],
  };
}

/**
 * Asks for the answers the selection needs that are missing or asked for again, then adds the
 * saved ones: personal always, evals, language and 1Password only when their rule is selected.
 */
async function withAnswers(
  options: RunOptions,
  dir: string,
  selection: Selection,
  env: NodeJS.ProcessEnv,
): Promise<Selection> {
  const files = answerFiles(dir);
  const wanted: WantedAnswers = {
    evals: selectsSection(selection, 'evals'),
    language: selectsSection(selection, 'language'),
    onePasswordFragment: selectedFragment(selection, '1password'),
  };
  await askMissingAnswers(options, files, wanted);
  return withSavedAnswers(selection, files, wanted, env);
}

type AnswerFiles = ReturnType<typeof answerFiles>;

interface WantedAnswers {
  evals: boolean;
  language: boolean;
  onePasswordFragment: string | undefined;
}

async function askMissingAnswers(
  options: RunOptions,
  files: AnswerFiles,
  wanted: WantedAnswers,
): Promise<void> {
  const shouldAsk = (topic: InterviewTopic) =>
    options.interactive &&
    !options.dryRun &&
    (!existsSync(files[topic]) || Boolean(options.reinterview?.includes(topic)));

  if (shouldAsk('personal')) {
    await offerInterview(options, files.personal, CLAUDE_INTERVIEWS.personal);
  }
  if (wanted.evals && shouldAsk('evals')) {
    await offerInterview(options, files.evals, CLAUDE_INTERVIEWS.evals);
  }
  if (wanted.language && shouldAsk('language')) {
    const languages = await askLanguages();
    if (languages) await saveJsonAnswer(files.language, languages);
  }
  if (wanted.onePasswordFragment && shouldAsk('1password')) {
    const onePassword = await askOnePassword();
    if (onePassword) await saveJsonAnswer(files['1password'], onePassword);
  }
}

async function withSavedAnswers(
  selection: Selection,
  files: AnswerFiles,
  wanted: WantedAnswers,
  env: NodeJS.ProcessEnv,
): Promise<Selection> {
  const personal = [...(selection.personal ?? [])];
  const sections = [...(selection.sections ?? [])];
  if (existsSync(files.personal)) {
    const { id, label } = CLAUDE_INTERVIEWS.personal;
    personal.push(sectionItem(id, label, files.personal));
  }
  if (wanted.evals && existsSync(files.evals)) {
    sections.push({ id: 'evals', text: (await readFile(files.evals, 'utf8')).trim() });
  }
  if (wanted.language && existsSync(files.language)) {
    const raw = await readFile(files.language, 'utf8');
    sections.push({
      id: 'language',
      text: languageSection(parseLanguageAnswers(raw, files.language)),
    });
  }
  if (wanted.onePasswordFragment && existsSync(files['1password'])) {
    const saved = await savedOnePassword(files['1password'], wanted.onePasswordFragment, env);
    sections.push(saved.section);
    if (saved.functions) personal.push(saved.functions);
  }
  return { ...selection, personal, sections };
}

/** The 1Password rule with the saved accounts and commands, and the item that installs them. */
async function savedOnePassword(path: string, fragment: string, env: NodeJS.ProcessEnv) {
  const answers = parseOnePasswordAnswers(await readFile(path, 'utf8'), path);
  const base = await readFile(new URL(fragment, PAYLOAD_DIR), 'utf8');
  const functions = opFunctionsItem(answers, env);
  if (!functions && answers.serviceAccounts.length > 0) {
    p.log.warn(
      'Your shell is neither zsh nor bash, so setup-ai cannot add the 1Password commands; source them yourself.',
    );
  }
  return { section: { id: '1password', text: onePasswordSection(base, answers) }, functions };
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

const GROUP_BY_CATEGORY = new Map<CategoryId, (typeof RULE_GROUPS)[number]>();
for (const group of RULE_GROUPS) {
  for (const id of group.categories) GROUP_BY_CATEGORY.set(id, group);
}

const labelOf = (id: CategoryId) => CATEGORIES.find((c) => c.id === id)?.label ?? id;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function askRuleSelection({
  categories: initialCategories,
  rules: initialRules,
}: Selection): Promise<Pick<Selection, 'categories' | 'rules'>> {
  const top = CATEGORIES.flatMap<{ value: CategoryId; label: string; hint?: string }>(
    ({ id, label, hint }) => {
      const group = GROUP_BY_CATEGORY.get(id);
      if (!group) return [{ value: id, label, hint }];
      return group.categories[0] === id ? [{ value: id, label: group.label }] : [];
    },
  );
  const initialGroupKeys = new Set(
    initialCategories.map((id) => GROUP_BY_CATEGORY.get(id)?.categories[0] ?? id),
  );
  const selectedGroupKeys = answered(
    await p.multiselect<CategoryId>({
      message: 'What should be set up? Unchecked categories are not installed.',
      options: top,
      initialValues: [...initialGroupKeys],
      required: true,
    }),
  );

  const categories = new Set<CategoryId>();
  const rules: string[] = [];
  for (const id of selectedGroupKeys) {
    const group = GROUP_BY_CATEGORY.get(id);
    if (!group) {
      categories.add(id);
      continue;
    }
    const leaves = RULE_CHOICES.filter((rule) => GROUP_BY_CATEGORY.get(rule.category) === group);
    const checked = answered(
      await p.multiselect<string>({
        message: `Which rules and plugins for ${group.label}?`,
        options: leaves.map(({ id, label, hint }) => ({ value: id, label, hint })),
        initialValues: leaves
          .filter(
            (rule) =>
              (!initialGroupKeys.has(id) || initialCategories.includes(rule.category)) &&
              (initialRules?.includes(rule.id) ?? true),
          )
          .map((rule) => rule.id),
        required: false,
      }),
    );
    for (const rule of leaves) {
      if (!checked.includes(rule.id)) continue;
      categories.add(rule.category);
      rules.push(rule.id);
    }
  }

  return { categories: [...categories], rules };
}

async function ask(
  selection: Selection,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Promise<Selection> {
  const narrowed = { ...selection, ...(await askRuleSelection(selection)) };
  const choices = scopeChoices(narrowed, platform);
  const globally =
    choices.length === 0
      ? []
      : answered(
          await p.multiselect<CategoryId>({
            message:
              'Which selected categories should be installed globally? Unchecked categories go to this project, except global-only items.',
            options: choices.map((id) => ({
              value: id,
              label: RECOMMENDED_GLOBAL.includes(id)
                ? `${labelOf(id)} (global recommended)`
                : labelOf(id),
            })),
            initialValues: selection.global.filter((id) => choices.includes(id)),
            required: false,
          }),
        );

  const answers = { ...narrowed, global: globally };
  const configs = findConfigDirs(env);
  const anyGlobal = resolveItems(answers, '', env, platform).some(
    ({ target }) => target.scope === 'global',
  );
  if (!anyGlobal || configs.length < 2) return answers;
  const instances = answered(
    await p.multiselect<string>({
      message: 'Which agents and config dirs should get the global items?',
      options: configs.map((c) => ({ value: c.name, label: c.name, hint: c.dir })),
      initialValues: chosenConfigDirs(selection.instances, env).map((c) => c.name),
      required: true,
    }),
  );
  return { ...answers, instances };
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

function summary(
  planned: readonly PlannedItem[],
  projectDir: string,
  platform: NodeJS.Platform,
): string {
  const shorten = shortener(projectDir);
  return planned
    .map(({ item, target, forced, commandCopy }) => {
      const scope = `${targetLabel(target)}${forced ? ', the only scope it supports' : ''}`;
      const changes = planItem(item, target, platform);
      if (commandCopy) changes.unshift({ type: 'write-file', path: commandCopy.path });
      const lines = changes.map((change) => `    ${describeChange(change, shorten)}`);
      return [`${item.label} (${scope})`, ...lines].join('\n');
    })
    .join('\n');
}

async function finalSelection(
  options: RunOptions,
  env: NodeJS.ProcessEnv,
  machine: Machine,
): Promise<Selection> {
  let selection: Selection = {
    categories: options.only ?? DEFAULT_CATEGORIES,
    rules: options.rules,
    global: options.global ?? RECOMMENDED_GLOBAL,
    instances: options.instances,
    personal: options.personal,
  };
  if (options.interactive) selection = await ask(selection, env, machine.platform);
  if (options.answersDir) {
    selection = await withAnswers(options, options.answersDir, selection, env);
  }

  if (selection.categories.includes('code-search')) {
    const embedding = await chooseEmbedding(options, machine);
    selection = { ...selection, postInstall: { 'zvec-grep': [setModelCommand(embedding)] } };
  }
  return selection;
}

async function installBundledWt(
  { from, path }: NonNullable<PlannedItem['commandCopy']>,
  backups: Set<string>,
): Promise<void> {
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (
    existing &&
    (!existing.isFile() ||
      !/^#![^\n]*\n# Managed by setup-ai: wt\n/.test(await readFile(path, 'utf8')))
  ) {
    throw new Error(`Not overwriting an unmanaged command at ${path}`);
  }
  const content = await readFile(new URL(from, PAYLOAD_DIR));
  const result = await writeFileAtomic(path, content, 0o755, backups);
  p.log.message(`${result}: ${path}`);
}

export async function run(options: RunOptions): Promise<PlannedItem[]> {
  p.intro('setup-ai');

  const env = options.env ?? process.env;
  const machine = options.machine ?? detectMachine();
  const platform = machine.platform;
  const selection = await finalSelection(options, env, machine);
  const planned = resolveItems(selection, options.projectDir, env, platform);
  for (const item of unsupportedItems(selection, platform)) {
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
    p.cancel(
      `Project items cannot go to your home directory. Run setup-ai from a project, or install them globally: --global ${projectCategories.join(',')}`,
    );
    process.exitCode = 1;
    return [];
  }
  p.note(summary(planned, options.projectDir, platform), 'Plan');
  const agents = new Set(planned.map(({ target }) => target.agent));
  for (const agent of agents) {
    if (agent === 'claude') continue;
    const claudeOnly = itemsNotFor(agent, selection).map((item) => item.id);
    if (claudeOnly.length > 0) p.log.info(`Not set up for ${agent}: ${claudeOnly.join(', ')}`);
  }

  if (options.dryRun) {
    p.outro('Dry run: nothing was written.');
    return planned;
  }
  if (options.interactive && !answered(await p.confirm({ message: 'Install?' }))) {
    p.cancel('Nothing was installed.');
    return planned;
  }

  const abort = new AbortController();
  const onSigint = () => abort.abort();
  process.once('SIGINT', onSigint);

  const backups = new Set<string>();
  const failed: string[] = [];
  let blockedByCommand: Item | undefined;
  for (const [index, { item, target, commandCopy }] of planned.entries()) {
    if (abort.signal.aborted) break;
    if (item === blockedByCommand) continue;
    const title = `${item.label} (${targetLabel(target)})`;
    // The plan keeps each item's targets adjacent and gives them the same item object.
    if (planned[index - 1]?.item !== item) {
      p.log.step(planned[index + 1]?.item === item ? `${item.label} (${target.scope})` : title);
    }
    if (commandCopy) {
      try {
        await installBundledWt(commandCopy, backups);
      } catch (error) {
        blockedByCommand = item;
        failed.push(title);
        p.log.error(`${title}: ${messageOf(error)}`);
        continue;
      }
    }
    try {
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
