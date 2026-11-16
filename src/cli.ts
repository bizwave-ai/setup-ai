#!/usr/bin/env node
import { Command } from 'commander';
import { run } from './run.ts';

const program = new Command()
  .name('setup-ai')
  .description('Set up the harness of AI coding agents')
  .option('-y, --yes', 'accept defaults without prompting', false)
  .option('--dry-run', 'show what would change without writing anything', false)
  .action(async (options: { yes: boolean; dryRun: boolean }) => {
    await run({ ...options, interactive: !options.yes && Boolean(process.stdout.isTTY) });
  });

await program.parseAsync();
