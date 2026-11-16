import { homedir } from 'node:os';
import { sep } from 'node:path';
import * as p from '@clack/prompts';
import { CATEGORIES } from './catalog/catalog.ts';
import type { CategoryId } from './catalog/types.ts';
import { installItem, planItem } from './installers/index.ts';
import { describeChange } from './installers/types.ts';
import { CATEGORY_IDS, type PlannedItem, resolveItems, scopeChoices } from './selection.ts';

export interface RunOptions {
  interactive: boolean;
  dryRun: boolean;
  only?: readonly CategoryId[];
  global?: readonly CategoryId[];
  projectDir: string;
  env?: NodeJS.ProcessEnv;
}

function answered<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) {
    p.cancel('Cancelled.');
    process.exit(130);
  }
  return value as Exclude<T, symbol>;
}

const labelOf = (id: CategoryId) => CATEGORIES.find((c) => c.id === id)?.label ?? id;

async function ask(
  categories: readonly CategoryId[],
  global: readonly CategoryId[],
): Promise<{ categories: CategoryId[]; global: CategoryId[] }> {
  const chosen = answered(
    await p.multiselect<CategoryId>({
      message: 'What should be set up?',
      options: CATEGORIES.map((c) => ({ value: c.id, label: c.label, hint: c.hint })),
      initialValues: categories,
      required: true,
    }),
  );

  const choices = scopeChoices(chosen);
  if (choices.length === 0) return { categories: chosen, global: [] };
  const globally = answered(
    await p.multiselect<CategoryId>({
      message: 'Which of them should be installed globally? The rest goes to this project.',
      options: choices.map((id) => ({ value: id, label: labelOf(id) })),
      initialValues: global.filter((id) => choices.includes(id)),
      required: false,
    }),
  );
  return { categories: chosen, global: globally };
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
      const scope = `${target.scope}${forced ? ', the only scope it supports' : ''}`;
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

  let selection = { categories: options.only ?? CATEGORY_IDS, global: options.global ?? [] };
  if (options.interactive) selection = await ask(selection.categories, selection.global);

  const planned = resolveItems(selection, options.projectDir, options.env);
  if (planned.length === 0) {
    p.outro('Nothing to set up.');
    return planned;
  }
  p.note(summary(planned, options.projectDir), 'Plan');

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
    const title = `${item.label} (${target.scope})`;
    const log = options.interactive ? p.taskLog({ title }) : plainLog(title);
    try {
      await installItem(item, target, {
        log: (line) => log.message(line),
        signal: abort.signal,
      });
      log.success(item.label);
    } catch (error) {
      failed.push(item.label);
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
