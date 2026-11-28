import { homedir } from 'node:os';
import { sep } from 'node:path';
import * as p from '@clack/prompts';
import { CATEGORIES } from './catalog/catalog.ts';
import type { CategoryId, Item } from './catalog/types.ts';
import {
  detectMachine,
  deviceFor,
  EMBEDDING_MODELS,
  type EmbeddingChoice,
  type Machine,
  recommendModel,
} from './embedding.ts';
import { installItem, planItem } from './installers/index.ts';
import { describeChange } from './installers/types.ts';
import {
  CATEGORY_IDS,
  chosenConfigDirs,
  type PlannedItem,
  resolveItems,
  type Selection,
  scopeChoices,
  unsupportedItems,
} from './selection.ts';
import { findConfigDirs } from './target.ts';

export interface RunOptions {
  interactive: boolean;
  dryRun: boolean;
  only?: readonly CategoryId[];
  global?: readonly CategoryId[];
  instances?: readonly string[];
  personal?: readonly Item[];
  /** zvec-grep model; recommended for this machine when omitted. */
  embedding?: string;
  projectDir: string;
  env?: NodeJS.ProcessEnv;
  machine?: Machine;
}

async function chooseEmbedding(options: RunOptions, machine: Machine): Promise<EmbeddingChoice> {
  if (options.embedding) {
    return { model: options.embedding, device: deviceFor(options.embedding, machine) };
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
  return { model, device: deviceFor(model, machine) };
}

function answered<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) {
    p.cancel('Cancelled.');
    process.exit(130);
  }
  return value as Exclude<T, symbol>;
}

const labelOf = (id: CategoryId) => CATEGORIES.find((c) => c.id === id)?.label ?? id;

async function ask(selection: Selection, env: NodeJS.ProcessEnv): Promise<Selection> {
  const chosen = answered(
    await p.multiselect<CategoryId>({
      message: 'What should be set up?',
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
            message: 'Which of them should be installed globally? The rest goes to this project.',
            options: choices.map((id) => ({ value: id, label: labelOf(id) })),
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
      message: 'Which Claude config dirs should get the global items?',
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

function summary(planned: readonly PlannedItem[], projectDir: string): string {
  const shorten = shortener(projectDir);
  return planned
    .map(({ item, target, forced }) => {
      const where = target.name ? `${target.scope}: ${target.name}` : target.scope;
      const scope = `${where}${forced ? ', the only scope it supports' : ''}`;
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

export async function run(options: RunOptions): Promise<PlannedItem[]> {
  p.intro('setup-ai');

  const env = options.env ?? process.env;
  let selection: Selection = {
    categories: options.only ?? CATEGORY_IDS,
    global: options.global ?? [],
    instances: options.instances,
    personal: options.personal,
  };
  if (options.interactive) selection = await ask(selection, env);

  const machine = options.machine ?? detectMachine();
  const platform = machine.platform;
  if (selection.categories.includes('code-search')) {
    selection = { ...selection, embedding: await chooseEmbedding(options, machine) };
  }
  const planned = resolveItems(selection, options.projectDir, env, platform);
  const skipped = unsupportedItems(selection.categories, platform);
  if (planned.length === 0) {
    p.outro('Nothing to set up.');
    return planned;
  }
  p.note(summary(planned, options.projectDir), 'Plan');
  for (const item of skipped) {
    p.log.info(`Skipped on ${platform}: ${item.label} (${item.platforms?.join(', ')} only)`);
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

  const failed: string[] = [];
  for (const { item, target } of planned) {
    if (abort.signal.aborted) break;
    const title = `${item.label} (${target.name ? `${target.scope}: ${target.name}` : target.scope})`;
    const log = options.interactive ? p.taskLog({ title }) : plainLog(title);
    try {
      await installItem(item, target, {
        log: (line) => log.message(line),
        signal: abort.signal,
      });
      log.success(item.label);
    } catch (error) {
      failed.push(target.name ? `${item.label} (${target.name})` : item.label);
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
  } else {
    p.outro('Done.');
  }
  return planned;
}
