#!/usr/bin/env node
import { resolve } from 'node:path';
import { Command, InvalidArgumentError } from 'commander';
import { answersDir, INTERVIEW_TOPICS, type InterviewTopic } from './answers.ts';
import { ALL_AGENTS, RULE_IDS } from './catalog/catalog.ts';
import type { CategoryId } from './catalog/types.ts';
import { loadProfile } from './profile.ts';
import { run } from './run.ts';
import {
  CATEGORY_IDS,
  isCategoryId,
  PERSONAL_SECTION,
  PLACEMENT_IDS,
  PLACEMENT_SCOPES,
  type PlacementOptions,
} from './selection.ts';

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

const commaList = (value: string) =>
  value.trim() === '' ? [] : value.split(',').map((id) => id.trim());

function ruleList(value: string): string[] {
  const ids = commaList(value);
  const unknown = ids.filter((id) => !RULE_IDS.includes(id));
  if (unknown.length > 0) {
    throw new InvalidArgumentError(
      `unknown ${unknown.join(', ')}; choose from ${RULE_IDS.join(', ')}`,
    );
  }
  return ids;
}

function topicList(value: string): InterviewTopic[] {
  const topics = value.split(',').map((topic) => topic.trim());
  const unknown = topics.filter(
    (topic) => !(INTERVIEW_TOPICS as readonly string[]).includes(topic),
  );
  if (unknown.length > 0) {
    throw new InvalidArgumentError(
      `unknown ${unknown.join(', ')}; choose from ${INTERVIEW_TOPICS.join(', ')}`,
    );
  }
  return topics as InterviewTopic[];
}

interface CliOptions extends PlacementOptions {
  yes: boolean;
  dryRun: boolean;
  only?: CategoryId[];
  rules?: string[];
  global?: CategoryId[];
  instances?: string[];
  embedding?: string;
  config?: string;
  interview?: true | InterviewTopic[];
}

const program = new Command()
  .name('setup-ai')
  .description('Set up the harness of AI coding agents')
  .option('-y, --yes', 'accept defaults without prompting', false)
  .option('--dry-run', 'show what would change without writing anything', false)
  .option('--agents <ids>', `comma-separated agent IDs: ${ALL_AGENTS.join(', ')}`, commaList)
  .option('--scope <scope>', `${PLACEMENT_SCOPES.join(' or ')} (default)`)
  .option('--global-items <ids>', "comma-separated global item IDs; '' selects none", commaList)
  .option('--project-items <ids>', "comma-separated project item IDs; '' selects none", commaList)
  .addHelpText(
    'after',
    `\nItem IDs: ${[...PLACEMENT_IDS, PERSONAL_SECTION].join(', ')}, or IDs from --config (mcp-NAME, skill-NAME, plugin-PLUGIN@MARKETPLACE).`,
  )
  .option(
    '--only <categories>',
    'comma-separated categories to set up (default: recommended categories)',
    categoryList,
  )
  .option(
    '--rules <ids>',
    "narrow Engineering & planning and Context & tool use only (comma-separated IDs; '' selects none); Git worktrees (wt) needs ~/.local/bin on PATH",
    ruleList,
  )
  .option(
    '--global <categories>',
    "comma-separated categories to install globally; '' opts out of the global recommendations",
    (value: string) => (value.trim() === '' ? [] : categoryList(value)),
  )
  .option(
    '--instances <names>',
    'comma-separated Claude config dirs for global items, e.g. default,work (default: all found)',
    (value: string) => value.split(',').map((name) => name.trim()),
  )
  .option(
    '--embedding <model>',
    'zvec-grep embedding model, e.g. local/potion-code-16m-v2 (default: recommended for this machine)',
  )
  .option('--config <path>', 'JSON profile with your selections and personal items')
  .option(
    '--interview [topics]',
    `ask again even when answers are saved beside the profile; comma-separated topics (${INTERVIEW_TOPICS.join(', ')}), all when omitted`,
    topicList,
  )
  .action(async ({ config, interview, ...options }: CliOptions) => {
    const profile = config ? await loadProfile(config) : undefined;
    const placement: PlacementOptions = {
      agents: options.agents ?? profile?.agents,
      scope: options.scope ?? profile?.scope,
      globalItems: options.globalItems ?? profile?.globalItems,
      projectItems: options.projectItems ?? profile?.projectItems,
    };
    if (options.scope === 'project' && !options.globalItems && profile?.globalItems?.length) {
      throw new Error(
        `${config} selects globalItems. Pass --global-items '' with --scope project to clear them.`,
      );
    }
    await run({
      ...options,
      ...placement,
      only: options.only ?? profile?.only,
      rules: options.rules ?? profile?.rules,
      global: options.global ?? profile?.global,
      instances: options.instances ?? profile?.instances,
      embedding: options.embedding ?? profile?.embedding,
      personal: profile?.items,
      answersDir: answersDir(config && resolve(config)),
      reinterview: interview === true ? INTERVIEW_TOPICS : interview,
      interactive: !options.yes && Boolean(process.stdout.isTTY),
      projectDir: process.cwd(),
    });
  });

await program.parseAsync();
