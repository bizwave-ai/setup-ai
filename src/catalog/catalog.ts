import type { Category, HookSpec, Item, PluginItem, Scope } from './types.ts';

const BOTH: readonly Scope[] = ['project', 'global'];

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
  { id: 'process-flow', label: 'Process flow', hint: 'plan first, plan review in Plannotator' },
  { id: 'context-saving', label: 'Context saving', hint: 'lean tool use, compaction' },
  {
    id: 'code-graph',
    label: 'Code graph (CBM)',
    hint: 'codebase-memory-mcp, its hooks and agents',
  },
  {
    id: 'security-hooks',
    label: 'Security hooks',
    hint: 'block dangerous commands, protect secrets',
  },
  {
    id: 'conveniences',
    label: 'Conveniences',
    hint: 'sound notifications, status line, output style',
  },
];

const CC_TOOLKIT = { name: 'cc-toolkit', source: 'grixu/cc-toolkit' };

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

const CBM_AUGMENT: Omit<HookSpec, 'event' | 'matcher'> = {
  run: 'python3',
  script: 'hooks/cbm-hook-augment',
  timeout: 5,
  replaces: 'hook-augment',
};

export const ITEMS: readonly Item[] = [
  {
    kind: 'files',
    id: 'engineering-rules',
    category: 'engineering-rules',
    label: 'Engineering rules',
    scopes: BOTH,
    // The full comments rule is path-scoped, which works only from rules/; CLAUDE.md gets its gist.
    files: ['rules/comments.md'],
    claudeMd: [
      'claude-md/how-i-work.md',
      'claude-md/pnpm.md',
      'claude-md/check-docs.md',
      'claude-md/comments.md',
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
    files: [],
    claudeMd: ['claude-md/plan-first.md'],
  },

  {
    kind: 'files',
    id: 'context-rules',
    category: 'context-saving',
    label: 'Context-saving rules',
    scopes: BOTH,
    files: [],
    claudeMd: [
      'claude-md/save-context.md',
      'claude-md/tool-hygiene.md',
      'claude-md/after-compaction.md',
    ],
  },
  {
    kind: 'plugin',
    id: 'fast-jev-compaction',
    category: 'context-saving',
    label: 'fast-jev-compaction: verbatim compaction',
    scopes: BOTH,
    plugin: 'fast-jev-compaction',
    marketplace: { name: 'fast-jev-compaction', source: 'tamaratran/fast-jev-compaction' },
  },

  {
    kind: 'installer',
    id: 'codebase-memory-mcp',
    category: 'code-graph',
    label: 'codebase-memory-mcp server',
    scopes: ['global'],
    detect: { cmd: 'codebase-memory-mcp', args: ['--version'] },
    // Re-running the CBM installer fails on the patched agents from cbm-agents, hence the skip via mcpServer.
    install: { cmd: 'codebase-memory-mcp', args: ['install', '-y', '--clients=claude'] },
    // cbm-hooks replaces these; the installer re-creates them on every run.
    obsolete: [
      'hooks/cbm-code-discovery-gate',
      'hooks/cbm-session-reminder',
      'hooks/cbm-subagent-reminder',
    ],
    // Deferred behind ToolSearch, the model tends to load only search_code.
    mcpServer: { name: 'codebase-memory-mcp', fields: { alwaysLoad: true } },
  },
  {
    kind: 'files',
    id: 'cbm-hooks',
    category: 'code-graph',
    label: 'CBM hooks (search gate, graph hints, filtered augment)',
    scopes: BOTH,
    files: [
      'hooks/cbm-hook-augment',
      'hooks/cbm-bash-search-gate',
      'hooks/cbm-search-graph-hint',
      'hooks/cbm_graph_suggest.py',
    ],
    hooks: [
      ...(['startup', 'resume', 'clear', 'compact'] as const).map((matcher) => ({
        ...CBM_AUGMENT,
        event: 'SessionStart' as const,
        matcher,
      })),
      { ...CBM_AUGMENT, event: 'SubagentStart', matcher: '*' },
      { ...CBM_AUGMENT, event: 'PreToolUse', matcher: 'Grep|Glob|Bash' },
      { ...CBM_AUGMENT, event: 'PostToolUse', matcher: 'Read' },
      { event: 'PreToolUse', matcher: 'Bash', script: 'hooks/cbm-bash-search-gate', timeout: 5 },
      {
        event: 'PreToolUse',
        matcher: 'mcp__codebase-memory-mcp__search_code',
        run: 'python3',
        script: 'hooks/cbm-search-graph-hint',
        timeout: 5,
      },
    ],
  },
  {
    kind: 'files',
    id: 'cbm-agents',
    category: 'code-graph',
    label: 'CBM subagents',
    scopes: BOTH,
    files: [
      'agents/codebase-memory.md',
      'agents/codebase-memory-scout.md',
      'agents/codebase-memory-auditor.md',
    ],
  },
  {
    kind: 'files',
    id: 'cbm-rule',
    category: 'code-graph',
    label: 'Code-exploration rule',
    scopes: BOTH,
    files: ['rules/code-graph.md'],
  },

  {
    kind: 'files',
    id: 'security-hooks',
    category: 'security-hooks',
    label: 'Block dangerous commands, protect secrets',
    scopes: BOTH,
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
    files: [],
    claudeMd: ['claude-md/1password.md'],
  },

  ccToolkit('stop-sound', 'conveniences', 'stop-sound: chime when Claude waits for you'),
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
    category: 'conveniences',
    label: 'Attention-kind output style',
    scopes: BOTH,
    files: ['output-styles/attention-kind.md'],
  },
  {
    kind: 'files',
    id: 'event-logger',
    category: 'conveniences',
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
