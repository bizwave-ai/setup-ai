import type { Agent, Category, Item, PluginItem, Scope, SkillItem } from './types.ts';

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
    hint: 'fd3, dev-kit, code-review, tester, code-story, anti-slop, pr-proof',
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
    hint: 'global Context7 and Firecrawl servers, web search rule; keys from $CONTEXT7_API_KEY, $FIRECRAWL_API_KEY',
  },
  {
    id: 'skills',
    label: 'Skills',
    hint: 'writing for agents, humanizer, retro, teach, agent-browser, diagrams, Obsidian; always global',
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
];

const CC_TOOLKIT = { name: 'cc-toolkit', source: 'grixu/cc-toolkit' };

function skill(name: string, source: string, label: string): SkillItem {
  return {
    kind: 'skill',
    id: name,
    category: 'skills',
    label,
    scopes: ['global'],
    agents: ALL_AGENTS,
    source,
    skill: name,
  };
}

function ccToolkit(plugin: string, category: PluginItem['category'], label: string): PluginItem {
  return {
    kind: 'plugin',
    id: plugin,
    category,
    label,
    scopes: BOTH,
    plugin,
    marketplace: CC_TOOLKIT,
  };
}

export const ITEMS: readonly Item[] = [
  {
    kind: 'files',
    id: 'engineering-rules',
    category: 'engineering-rules',
    label: 'Engineering rules',
    scopes: BOTH,
    agents: ALL_AGENTS,
    // The full rules are path-scoped, which works only from rules/; CLAUDE.md gets their gist.
    files: ['rules/comments.md', 'rules/engineering-rules.md', 'rules/tests.md'],
    claudeMd: [
      'claude-md/how-i-work.md',
      'claude-md/pnpm.md',
      'claude-md/check-docs.md',
      'claude-md/comments.md',
      'claude-md/readability.md',
      'claude-md/testing.md',
      'claude-md/language.md',
      'claude-md/scope-discipline.md',
      'claude-md/commits.md',
    ],
  },

  ccToolkit('fd3', 'engineering-plugins', 'fd3: spec-driven delivery pipeline'),
  ccToolkit('code-review', 'engineering-plugins', 'code-review: multi-lens code review'),
  ccToolkit('dev-kit', 'engineering-plugins', 'dev-kit: CI fixes, PR shepherding, upgrades'),
  ccToolkit('pr-proof', 'engineering-plugins', 'pr-proof: proof that a PR works'),
  ccToolkit('tester', 'engineering-plugins', 'tester: test the running app from a spec or diff'),
  ccToolkit('code-story', 'engineering-plugins', 'code-story: explain a branch or PR as a page'),
  ccToolkit('anti-slop', 'engineering-plugins', 'anti-slop: rewrite AI-sounding prose'),

  {
    kind: 'plugin',
    id: 'plannotator',
    category: 'process-flow',
    label: 'Plannotator: plan review UI',
    scopes: BOTH,
    plugin: 'plannotator',
    marketplace: { name: 'plannotator', source: 'backnotprop/plannotator' },
  },
  {
    kind: 'files',
    id: 'plan-first',
    category: 'process-flow',
    label: 'Plan-first rule',
    scopes: BOTH,
    agents: ALL_AGENTS,
    files: [],
    claudeMd: ['claude-md/plan-first.md'],
  },

  {
    kind: 'files',
    id: 'context-rules',
    category: 'context-saving',
    label: 'Context-saving rules',
    scopes: ['global'],
    files: [],
    claudeMd: ['claude-md/save-context.md', 'claude-md/after-compaction.md'],
  },
  {
    kind: 'plugin',
    id: 'fast-jev-compaction',
    category: 'context-saving',
    label: 'fast-jev-compaction: verbatim compaction',
    scopes: ['global'],
    plugin: 'fast-jev-compaction',
    marketplace: { name: 'fast-jev-compaction', source: 'tamaratran/fast-jev-compaction' },
  },

  {
    kind: 'files',
    id: 'tool-call-hygiene',
    category: 'tool-call-hygiene',
    label: 'Tool call hygiene rule',
    scopes: BOTH,
    files: [],
    claudeMd: ['claude-md/tool-hygiene.md'],
  },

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
    scopes: ['global'],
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
    label: 'firecrawl: web search and scraping',
    scopes: ['global'],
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
    ],
  },
  {
    kind: 'files',
    id: '1password-rule',
    category: 'security-hooks',
    label: '1Password secrets rule',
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
];
