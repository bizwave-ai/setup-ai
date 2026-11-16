#!/usr/bin/env node
import { Command, InvalidArgumentError } from 'commander';
import type { CategoryId } from './catalog/types.ts';
import { run } from './run.ts';
import { CATEGORY_IDS, isCategoryId } from './selection.ts';

function categoryList(value: string): CategoryId[] {
  const ids = value.split(',').map((id) => id.trim());
  const unknown = ids.filter((id) => !isCategoryId(id));
  if (unknown.length > 0) {
    throw new InvalidArgumentError(
      `unknown ${unknown.join(', ')}; choose from ${CATEGORY_IDS.join(', ')}`,
    );
  }
  return ids as CategoryId[];
}

interface CliOptions {
  yes: boolean;
  dryRun: boolean;
  only?: CategoryId[];
  global?: CategoryId[];
}

const program = new Command()
  .name('setup-ai')
  .description('Set up the harness of AI coding agents')
  .option('-y, --yes', 'accept defaults without prompting', false)
  .option('--dry-run', 'show what would change without writing anything', false)
  .option(
    '--only <categories>',
    'comma-separated categories to set up (default: all)',
    categoryList,
  )
  .option('--global <categories>', 'comma-separated categories to install globally', categoryList)
  .action(async (options: CliOptions) => {
    await run({
      ...options,
      interactive: !options.yes && Boolean(process.stdout.isTTY),
      projectDir: process.cwd(),
    });
  });

await program.parseAsync();
