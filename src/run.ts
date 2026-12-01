import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, sep } from 'node:path';
import * as p from '@clack/prompts';
import { ALL_AGENTS, CATEGORIES } from './catalog/catalog.ts';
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
import { removeInstallBackups } from './fs.ts';
import { installItem, planItem } from './installers/index.ts';
import { describeChange } from './installers/types.ts';
import { claudeInterviewer, type Interviewer, type InterviewUi, interview } from './interview.ts';
import {
  chosenConfigDirs,
  itemsNotFor,
  type PlannedItem,
  resolveItems,
  type Selection,
  scopeChoices,
  unsupportedItems,
} from './selection.ts';
import { findConfigDirs, isHomeDir, type Target } from './target.ts';

export interface RunOptions {
  interactive: boolean;
  dryRun: boolean;
  only?: readonly CategoryId[];
  global?: readonly CategoryId[];
  instances?: readonly string[];
  personal?: readonly Item[];
  /** zvec-grep model; recommended for this machine when omitted. */
  embedding?: string;
  /** The personal CLAUDE.md section: written by the interview, added when it exists. */
  personalPath?: string;
  /** Interview again even when the personal section exists. */
  reinterview?: boolean;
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

async function offerInterview(options: RunOptions, path: string): Promise<void> {
  if (existsSync(path) && !options.reinterview) return;
  const wanted = answered(
    await p.confirm({
      message: 'Write a personal CLAUDE.md section with Claude? It asks a few questions about you.',
    }),
  );
  if (!wanted) return;
  let section: string | undefined;
  try {
    section = await interview(options.interviewer ?? claudeInterviewer(options.env), clackUi);
  } catch (error) {
    p.log.warn(
      `Skipped the personal section: ${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }
  if (!section) return;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${section.trim()}\n`);
  p.log.success(`Saved to ${path}; keep it next to your profile to reuse it on other machines.`);
}

function personalSection(path: string): FilesItem {
  return {
    kind: 'files',
    id: 'personal-section',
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

function answered<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) {
    p.cancel('Cancelled.');
    process.exit(130);
  }
  return value as Exclude<T, symbol>;
}

const DEFAULT_CATEGORIES: readonly CategoryId[] = CATEGORIES.filter((c) => !c.optIn).map(
  (c) => c.id,
);
const RECOMMENDED_GLOBAL: readonly CategoryId[] = CATEGORIES.filter(
  (c) => c.recommendedScope === 'global',
).map((c) => c.id);

const labelOf = (id: CategoryId) => CATEGORIES.find((c) => c.id === id)?.label ?? id;

async function ask(selection: Selection, env: NodeJS.ProcessEnv): Promise<Selection> {
  const chosen = answered(
    await p.multiselect<CategoryId>({
      message: 'What should be set up? Unchecked categories are not installed.',
      options: CATEGORIES.map((c) => ({ value: c.id, label: c.label, hint: c.hint })),
      initialValues: [...selection.categories],
      required: true,
    }),
  );

  const choices = scopeChoices(chosen);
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

  const answers = { ...selection, categories: chosen, global: globally };
  const configs = findConfigDirs(env);
  const anyGlobal = resolveItems(answers, '', env).some(({ target }) => target.scope === 'global');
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

function summary(planned: readonly PlannedItem[], projectDir: string): string {
  const shorten = shortener(projectDir);
  return planned
    .map(({ item, target, forced }) => {
      const scope = `${targetLabel(target)}${forced ? ', the only scope it supports' : ''}`;
      const changes = planItem(item, target).map(
        (change) => `    ${describeChange(change, shorten)}`,
      );
      return [`${item.label} (${scope})`, ...changes].join('\n');
    })
    .join('\n');
}

/** taskLog redraws with cursor escapes, which turn into noise in CI and agent logs. */
function plainLog(
  title: string,
): Pick<ReturnType<typeof p.taskLog>, 'message' | 'success' | 'error'> {
  p.log.step(title);
  return {
    message: (line) => p.log.message(line),
    success: () => {},
    error: (message) => p.log.error(message),
  };
}

async function finalSelection(
  options: RunOptions,
  env: NodeJS.ProcessEnv,
  machine: Machine,
): Promise<Selection> {
  let selection: Selection = {
    categories: options.only ?? DEFAULT_CATEGORIES,
    global: options.global ?? RECOMMENDED_GLOBAL,
    instances: options.instances,
    personal: options.personal,
  };
  if (options.interactive) selection = await ask(selection, env);
  if (options.personalPath) {
    if (options.interactive && !options.dryRun) {
      await offerInterview(options, options.personalPath);
    }
    if (existsSync(options.personalPath)) {
      selection = {
        ...selection,
        personal: [...(selection.personal ?? []), personalSection(options.personalPath)],
      };
    }
  }

  if (selection.categories.includes('code-search')) {
    const embedding = await chooseEmbedding(options, machine);
    selection = { ...selection, postInstall: { 'zvec-grep': [setModelCommand(embedding)] } };
  }
  return selection;
}

export async function run(options: RunOptions): Promise<PlannedItem[]> {
  p.intro('setup-ai');

  const env = options.env ?? process.env;
  const machine = options.machine ?? detectMachine();
  const platform = machine.platform;
  const selection = await finalSelection(options, env, machine);
  const planned = resolveItems(selection, options.projectDir, env, platform);
  const skipped = unsupportedItems(selection.categories, platform);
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
  p.note(summary(planned, options.projectDir), 'Plan');
  for (const item of skipped) {
    p.log.info(`Skipped on ${platform}: ${item.label} (${item.platforms?.join(', ')} only)`);
  }
  const agents = new Set(planned.map(({ target }) => target.agent));
  for (const agent of agents) {
    if (agent === 'claude') continue;
    const claudeOnly = itemsNotFor(agent, selection.categories).map((item) => item.id);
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
  for (const { item, target } of planned) {
    if (abort.signal.aborted) break;
    const title = `${item.label} (${targetLabel(target)})`;
    const log = options.interactive ? p.taskLog({ title }) : plainLog(title);
    try {
      await installItem(item, target, {
        log: (line) => log.message(line),
        signal: abort.signal,
        backups,
      });
      log.success(item.label);
    } catch (error) {
      failed.push(title);
      log.error(`${item.label}: ${error instanceof Error ? error.message : String(error)}`);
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
    p.log.error(
      `Could not remove backup ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (leftovers.length > 0) {
    process.exitCode = 1;
    p.outro('Installed, but could not remove some backups.');
  } else {
    p.outro('Done.');
  }
  return planned;
}
