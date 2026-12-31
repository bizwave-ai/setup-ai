import type {
  Agent,
  Category,
  CategoryId,
  FilesItem,
  Item,
  PluginItem,
  Scope,
  SkillItem,
} from './types.ts';

const BOTH: readonly Scope[] = ['project', 'global'];
export const ALL_AGENTS: readonly Agent[] = ['claude', 'codex', 'omp'];

export const CATEGORIES: readonly Category[] = [
  {
    id: 'engineering-rules',
    label: 'Engineering rules',
    hint: 'how to work, pnpm, docs, scope, commits, comments',
  },
  {
    id: 'engineering-plugins',
    label: 'Engineering plugins',
    hint: 'fd3, dev-kit, code-review, tester, Collegium, code-story, anti-slop, pr-proof',
  },
  { id: 'process-flow', label: 'AI process flow', hint: 'plan first, plan review in Plannotator' },
  {
    id: 'context-saving',
    label: 'Context saving',
    hint: 'global only: save context, after compaction, verbatim compaction',
    optIn: true,
  },
  {
    id: 'tool-call-hygiene',
    label: 'Tool call hygiene',
    hint: 'rule for making tool calls',
    optIn: true,
    recommendedScope: 'global',
  },
  {
    id: 'code-search',
    label: 'Code search (zvec-grep)',
    hint: 'global zg CLI, code-index plugin for per-repo setup',
  },
  {
    id: 'mcp-servers',
    label: 'MCP servers',
    hint: 'Context7 server, Firecrawl server with its web search rule; keys from $CONTEXT7_API_KEY, $FIRECRAWL_API_KEY',
  },
  {
    id: 'skills',
    label: 'Skills',
    hint: 'writing for agents, humanizer, retro, teach, agent-browser, diagrams, Obsidian',
    recommendedScope: 'global',
  },
  {
    id: 'security-hooks',
    label: 'Security hooks',
    hint: 'block dangerous commands, protect secrets',
  },
  {
    id: 'conveniences',
    label: 'Conveniences',
    hint: 'macOS chime, global-only status line',
  },
  {
    id: 'output-style',
    label: 'Output style',
    hint: 'Attention-kind output style',
    optIn: true,
    recommendedScope: 'global',
  },
  {
    id: 'event-logger',
    label: 'Event logger',
    hint: 'records hook events for debugging',
    optIn: true,
    recommendedScope: 'global',
  },
  {
    id: 'claude-settings',
    label: 'Claude Code settings',
    hint: 'models, compaction, attribution, privacy and optional WebFetch disabling with Firecrawl',
    optIn: true,
    recommendedScope: 'global',
  },
];

export const RULE_GROUPS = [
  { categories: ['engineering-rules', 'process-flow'], label: 'Engineering & planning' },
  { categories: ['context-saving', 'tool-call-hygiene'], label: 'Context & tool use' },
] as const satisfies readonly { categories: readonly CategoryId[]; label: string }[];

/** Only global: settings a repository sets apply to everyone who opens it. */
function claudeSettings(
  id: string,
  label: string,
  settings: Readonly<Record<string, unknown>>,
): FilesItem {
  return {
    kind: 'files',
    id,
    category: 'claude-settings',
    label,
    scopes: id === 'claude-no-web-fetch' ? BOTH : ['global'],
    files: [],
    settings,
  };
}

const gitWorktrees: FilesItem = {
  kind: 'files',
  id: 'git-worktrees',
  category: 'engineering-rules',
  label: 'Git worktrees (wt)',
  scopes: BOTH,
  agents: ALL_AGENTS,
  platforms: ['darwin', 'linux'],
  files: [],
  claudeMd: ['claude-md/git-worktrees.md'],
  bundledCommands: ['bin/wt', 'bin/wt-clean'],
};

const plannotator: PluginItem = {
  kind: 'plugin',
  id: 'plannotator',
  category: 'process-flow',
  label: 'Plannotator plugin: plan review UI',
  scopes: BOTH,
  plugin: 'plannotator',
  marketplace: { name: 'plannotator', source: 'backnotprop/plannotator' },
};

const aiDocs: FilesItem = {
  kind: 'files',
  id: 'ai-docs',
  category: 'engineering-rules',
  label: 'AI documentation (.ai/ directory)',
  directories: ['.ai/plans', '.ai/specs'],
  scopes: ['project'],
  agents: ALL_AGENTS,
  files: [],
  claudeMd: ['claude-md/ai-docs.md'],
  settings: { plansDirectory: '.ai/plans' },
};

const aiSdlc: FilesItem = {
  kind: 'files',
  id: 'ai-sdlc',
  category: 'engineering-rules',
  label: 'AI SDLC',
  agents: ['claude', 'omp'],
  scopes: BOTH,
  requires: 'engineering-plugins',
  files: [],
  claudeMd: ['claude-md/ai-sdlc.md'],
};

const planFirst: FilesItem = {
  kind: 'files',
  id: 'plan-first',
  category: 'process-flow',
  label: 'Plan-first rule',
  scopes: BOTH,
  agents: ALL_AGENTS,
  files: [],
  claudeMd: ['claude-md/plan-first.md'],
};

const fastJevCompaction: PluginItem = {
  kind: 'plugin',
  id: 'fast-jev-compaction',
  category: 'context-saving',
  label: 'fast-jev-compaction plugin: verbatim compaction',
  scopes: ['global'],
  plugin: 'fast-jev-compaction',
  marketplace: { name: 'fast-jev-compaction', source: 'tamaratran/fast-jev-compaction' },
};

const toolCallHygiene: FilesItem = {
  kind: 'files',
  id: 'tool-call-hygiene',
  category: 'tool-call-hygiene',
  label: 'Tool call hygiene rule',
  agents: ALL_AGENTS,
  scopes: BOTH,
  files: [],
  claudeMd: ['claude-md/tool-hygiene.md'],
};

const engineeringRules = {
  kind: 'files',
  id: 'engineering-rules',
  category: 'engineering-rules',
  label: 'Engineering rules',
  scopes: BOTH,
  agents: ALL_AGENTS,
} satisfies Omit<FilesItem, 'files'>;

const tests: FilesItem = {
  kind: 'files',
  id: 'tests',
  category: 'engineering-rules',
  label: 'Automated tests',
  scopes: BOTH,
  agents: ALL_AGENTS,
  files: ['rules/tests.md'],
  claudeMd: ['claude-md/tests.md'],
  coveredByPlugin: [{ file: 'rules/tests.md', plugin: 'test-writing' }],
};

const contextRules = {
  kind: 'files',
  id: 'context-rules',
  category: 'context-saving',
  label: 'Context-saving rules',
  scopes: ['global'],
} satisfies Omit<FilesItem, 'files'>;

interface RuleChoice {
  id: string;
  category: CategoryId;
  label: string;
  hint?: string;
  itemId: string;
  fragment?: string;
  scopedRulePath?: string;
}

function fragmentRule(
  batch: Pick<FilesItem, 'id' | 'category' | 'scopes' | 'agents'>,
  id: string,
  label: string,
  scopedRulePath?: string,
): RuleChoice {
  return {
    id,
    category: batch.category,
    label,
    hint: ruleHint(batch),
    itemId: batch.id,
    fragment: `claude-md/${id}.md`,
    scopedRulePath,
  };
}

function ruleHint({ scopes, agents }: Pick<Item, 'scopes' | 'agents'>, hint?: string) {
  const restrictions = [
    !scopes.includes('project') && 'global only',
    !scopes.includes('global') && 'project only',
    !agents && 'Claude only',
    hint,
  ].filter(Boolean);
  return restrictions.join(', ') || undefined;
}

function standaloneRule(item: Item, hint?: string): RuleChoice {
  const { id, category, label } = item;
  return { id, category, label, itemId: id, hint: ruleHint(item, hint) };
}

export const RULE_CHOICES: readonly RuleChoice[] = [
  fragmentRule(engineeringRules, 'how-i-work', 'How I work'),
  fragmentRule(engineeringRules, 'pnpm', 'Use pnpm'),
  fragmentRule(engineeringRules, 'check-docs', 'Check official documentation'),
  fragmentRule(engineeringRules, 'comments', 'Comments', 'rules/comments.md'),
  fragmentRule(
    engineeringRules,
    'readability',
    'Source code: readability and design',
    'rules/engineering-rules.md',
  ),
  fragmentRule(engineeringRules, 'language', 'Languages for conversation, code, commits and docs'),
  fragmentRule(engineeringRules, 'scope-discipline', 'Scope discipline'),
  fragmentRule(engineeringRules, 'commits', 'Commits'),
  standaloneRule(aiDocs, 'saves plan mode plans to .ai/plans'),
  standaloneRule(tests),
  fragmentRule(engineeringRules, 'evals', 'Running evals'),
  standaloneRule(gitWorktrees, 'put ~/.local/bin on PATH (macOS and Linux)'),
  standaloneRule(aiSdlc, 'installs only with Engineering plugins'),
  standaloneRule(planFirst),
  standaloneRule(plannotator),
  fragmentRule(contextRules, 'save-context', 'Save context'),
  fragmentRule(contextRules, 'after-compaction', 'After compaction'),
  standaloneRule(fastJevCompaction),
  standaloneRule(toolCallHygiene),
];

export const RULE_IDS: readonly string[] = RULE_CHOICES.map(({ id }) => id);

function ruleFiles(choices: readonly RuleChoice[]): Pick<FilesItem, 'files' | 'claudeMd'> {
  return {
    files: choices.flatMap(({ scopedRulePath }) => (scopedRulePath ? [scopedRulePath] : [])),
    claudeMd: choices.flatMap(({ fragment }) => (fragment ? [fragment] : [])),
  };
}

function rulesFor(itemId: string): RuleChoice[] {
  return RULE_CHOICES.filter((rule) => rule.itemId === itemId);
}

export function narrowRuleItem(item: Item, rules: ReadonlySet<string>): Item | undefined {
  const choices = rulesFor(item.id);
  if (!choices.length) return item;
  const selected = choices.filter(({ id }) => rules.has(id));
  if (!selected.length) return undefined;
  return item.kind === 'files' && selected[0]?.fragment
    ? { ...item, ...ruleFiles(selected) }
    : item;
}

const CC_TOOLKIT = { name: 'cc-toolkit', source: 'grixu/cc-toolkit' };

function skill(name: string, source: string, label: string): SkillItem {
  return {
    kind: 'skill',
    id: name,
    category: 'skills',
    label,
    scopes: BOTH,
    agents: ALL_AGENTS,
    source,
    skill: name,
  };
}

function ccToolkit(plugin: string, category: PluginItem['category'], label: string): PluginItem {
  return {
    kind: 'plugin',
    id: plugin,
    agents:
      plugin === 'code-review'
        ? ALL_AGENTS
        : category === 'engineering-plugins'
          ? ['claude', 'omp']
          : ['claude'],
    category,
    label,
    scopes: BOTH,
    plugin,
    marketplace: CC_TOOLKIT,
  };
}

export const ITEMS: readonly Item[] = [
  {
    ...engineeringRules,
    ...ruleFiles(rulesFor(engineeringRules.id)),
  },
  aiDocs,
  aiSdlc,
  tests,
  {
    ...ccToolkit(
      'test-writing',
      'engineering-plugins',
      'test-writing: automated testing practices',
    ),
    partOf: tests.id,
  },
  gitWorktrees,

  ccToolkit('fd3', 'engineering-plugins', 'fd3: spec-driven delivery pipeline'),
  ccToolkit('code-review', 'engineering-plugins', 'code-review: multi-lens code review'),
  ccToolkit('dev-kit', 'engineering-plugins', 'dev-kit: CI fixes, PR shepherding, upgrades'),
  ccToolkit('pr-proof', 'engineering-plugins', 'pr-proof: proof that a PR works'),
  ccToolkit('tester', 'engineering-plugins', 'tester: test the running app from a spec or diff'),
  {
    ...ccToolkit('collegium', 'engineering-plugins', 'Collegium: delegate to Codex or oh-my-pi'),
    agents: ['claude'],
    optIn: true,
  },
  ccToolkit('code-story', 'engineering-plugins', 'code-story: explain a branch or PR as a page'),
  ccToolkit('anti-slop', 'engineering-plugins', 'anti-slop: rewrite AI-sounding prose'),

  plannotator,
  planFirst,

  {
    ...contextRules,
    ...ruleFiles(rulesFor(contextRules.id)),
  },
  fastJevCompaction,
  toolCallHygiene,

  {
    kind: 'installer',
    id: 'zvec-grep',
    category: 'code-search',
    label: 'zvec-grep (zg): local semantic code search',
    scopes: ['global'],
    detect: { cmd: 'zg', args: ['--version'] },
    // pnpm 10+ runs a package's postinstall only for an approved build; it never asks without a TTY.
    install: {
      cmd: 'pnpm',
      args: ['add', '-g', '@zvec/zvec-grep', '--allow-build=@zvec/zvec-grep'],
    },
  },
  // Indexing, the MCP server and its rules are per repo, set up there by /code-index:setup.
  ccToolkit('code-index', 'code-search', 'code-index: /code-index:setup for zvec-grep per repo'),

  {
    kind: 'mcp',
    id: 'context7',
    category: 'mcp-servers',
    label: 'context7: current library docs',
    scopes: BOTH,
    agents: ALL_AGENTS,
    server: {
      name: 'context7',
      url: 'https://mcp.context7.com/mcp',
      // Works without a key at a lower rate limit.
      headers: { CONTEXT7_API_KEY: { env: 'CONTEXT7_API_KEY', optional: true } },
    },
  },
  {
    kind: 'mcp',
    id: 'firecrawl',
    category: 'mcp-servers',
    label: 'firecrawl: web search and scraping, with a rule to use it',
    scopes: BOTH,
    agents: ALL_AGENTS,
    server: {
      name: 'firecrawl',
      url: 'https://mcp.firecrawl.dev/v2/mcp',
      headers: { Authorization: { env: 'FIRECRAWL_API_KEY', prefix: 'Bearer ' } },
    },
  },
  {
    kind: 'files',
    id: 'web-search-rule',
    category: 'mcp-servers',
    label: 'Rule: search the web with firecrawl',
    partOf: 'firecrawl',
    scopes: BOTH,
    agents: ALL_AGENTS,
    files: [],
    claudeMd: ['claude-md/web-search.md'],
  },

  skill(
    'writing-for-agents',
    'mattpocock/skills',
    'writing-for-agents: skills, AGENTS.md, CLAUDE.md',
  ),
  skill('retro', 'mattpocock/skills', 'retro: retrospective on a coding session'),
  skill('teach', 'mattpocock/skills', 'teach: learn a skill or concept in the workspace'),
  skill('wait-what', 'mattpocock/skills', 'wait-what: re-pitch a message that did not land'),
  skill('humanizer', 'blader/humanizer', 'humanizer: make text sound less AI-generated'),
  {
    kind: 'installer',
    id: 'agent-browser-runtime',
    category: 'skills',
    label: 'Agent Browser CLI and Chromium',
    scopes: ['global'],
    agents: ALL_AGENTS,
    detect: { cmd: 'agent-browser', args: ['--version'] },
    install: { cmd: 'pnpm', args: ['add', '-g', 'agent-browser'] },
    postInstall: [{ cmd: 'agent-browser', args: ['install'] }],
  },
  skill('agent-browser', 'vercel-labs/agent-browser', 'agent-browser: drive a real Chrome'),
  skill(
    'fireworks-tech-graph',
    'yizhiyanhua-ai/fireworks-tech-graph',
    'fireworks-tech-graph: technical diagrams',
  ),
  skill(
    'obsidian-markdown',
    'kepano/obsidian-skills',
    'obsidian-markdown: Obsidian Flavored Markdown',
  ),
  skill('obsidian-bases', 'kepano/obsidian-skills', 'obsidian-bases: Obsidian Bases files'),
  skill(
    'obsidian-cli',
    'kepano/obsidian-skills',
    'obsidian-cli: manage a vault with the Obsidian CLI',
  ),

  {
    kind: 'files',
    id: 'security-hooks',
    category: 'security-hooks',
    label: 'Block dangerous commands, protect secrets',
    scopes: BOTH,
    agents: ALL_AGENTS,
    files: ['hooks/block-dangerous-commands.js', 'hooks/protect-secrets.js'],
    hooks: [
      {
        event: 'PreToolUse',
        matcher: 'Bash',
        run: 'node',
        script: 'hooks/block-dangerous-commands.js',
      },
      {
        event: 'PreToolUse',
        matcher: 'Read|Edit|Write|Bash',
        run: 'node',
        script: 'hooks/protect-secrets.js',
      },
      // Grep is a tool only in Code Mode, a session without Bash or a subagent that lists it.
      // Its own group leaves the one above untouched, so an earlier install gains one hook.
      {
        event: 'PreToolUse',
        matcher: 'Grep',
        run: 'node',
        script: 'hooks/protect-secrets.js',
      },
    ],
  },
  {
    kind: 'files',
    id: '1password-rule',
    category: 'security-hooks',
    label: 'One Password Service Account',
    scopes: BOTH,
    agents: ALL_AGENTS,
    files: [],
    claudeMd: ['claude-md/1password.md'],
  },

  {
    ...ccToolkit('stop-sound', 'conveniences', 'stop-sound: chime when Claude waits for you'),
    // It plays clips with afplay, which only macOS has.
    platforms: ['darwin'],
  },
  {
    kind: 'files',
    id: 'statusline',
    category: 'conveniences',
    label: 'Status line: model, context, usage limits',
    // Claude Code documents $CLAUDE_PROJECT_DIR for hooks only, so a project status line has no portable path.
    scopes: ['global'],
    files: ['statusline.sh'],
    statusLine: { script: 'statusline.sh' },
  },
  {
    kind: 'files',
    id: 'attention-kind',
    category: 'output-style',
    label: 'Attention-kind output style',
    scopes: BOTH,
    files: ['output-styles/attention-kind.md'],
    settings: { outputStyle: 'Attention-kind' },
  },
  {
    kind: 'files',
    id: 'event-logger',
    category: 'event-logger',
    label: 'Hook event logger (debugging)',
    scopes: BOTH,
    files: ['hooks/event-logger.py'],
    hooks: (
      [
        'PreToolUse',
        'PostToolUse',
        'Notification',
        'Stop',
        'SubagentStart',
        'SubagentStop',
      ] as const
    ).map((event) => ({ event, run: 'python3' as const, script: 'hooks/event-logger.py' })),
  },

  claudeSettings('claude-models', 'Models, effort and subagent limits', {
    env: { CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '40', CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '5' },
  }),
  claudeSettings('claude-compaction', 'Context: compact at 30%, skill list at 20%', {
    env: { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '30', CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: '100000' },
    skillListingBudgetFraction: 0.2,
  }),
  claudeSettings('claude-no-web-fetch', 'Turn off WebFetch, for use with firecrawl', {
    env: { CLAUDE_CODE_DISABLE_WEB_FETCH: '1' },
  }),
  claudeSettings('claude-attribution', 'Git: no Claude attribution in commits and PRs', {
    attribution: { commit: '', pr: '', sessionUrl: false },
  }),
  claudeSettings('claude-privacy', 'Keep transcripts 365 days, no feedback surveys', {
    env: { CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1' },
    cleanupPeriodDays: 365,
  }),
];
