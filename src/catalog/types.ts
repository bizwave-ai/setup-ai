export type Scope = 'project' | 'global';

export type CategoryId =
  | 'engineering-rules'
  | 'engineering-plugins'
  | 'process-flow'
  | 'context-saving'
  | 'code-graph'
  | 'security-hooks'
  | 'conveniences';

export interface Category {
  id: CategoryId;
  label: string;
  hint: string;
}

export type HookEvent =
  | 'PreToolUse'
  | 'PostToolUse'
  | 'Notification'
  | 'UserPromptSubmit'
  | 'SessionStart'
  | 'SessionEnd'
  | 'Stop'
  | 'SubagentStart'
  | 'SubagentStop';

export interface HookSpec {
  event: HookEvent;
  matcher?: string;
  /** Interpreter; omitted when the script is executable on its own. */
  run?: 'node' | 'python3';
  /** Path inside the config dir, e.g. `hooks/protect-secrets.js`. */
  script: string;
  timeout?: number;
  /** Removes other hooks of this event whose command or args contain this text. */
  replaces?: string;
}

export interface Command {
  cmd: string;
  args: readonly string[];
}

interface ItemBase {
  id: string;
  category: CategoryId;
  label: string;
  /** Scopes the item can be installed in; the first one is used when the chosen scope is missing. */
  scopes: readonly Scope[];
}

export interface PluginItem extends ItemBase {
  kind: 'plugin';
  plugin: string;
  marketplace: { name: string; source: string };
}

export interface FilesItem extends ItemBase {
  kind: 'files';
  /** Paths inside `payload/`, which mirrors the layout of a Claude config dir. */
  files: readonly string[];
  /** Fragments inside `payload/claude-md/`, each added as its own section of CLAUDE.md. */
  claudeMd?: readonly string[];
  hooks?: readonly HookSpec[];
  statusLine?: { script: string };
}

export interface InstallerItem extends ItemBase {
  kind: 'installer';
  /** Succeeds when the tool is on PATH. */
  detect: Command;
  install: Command;
  /** Paths inside the config dir that the tool's installer creates but nothing uses; removed afterwards. */
  obsolete?: readonly string[];
  /**
   * The user-scope MCP server the tool's installer registers, and fields set on it.
   * An existing entry means the tool is set up, so `install` is skipped.
   */
  mcpServer?: { name: string; fields: Readonly<Record<string, unknown>> };
}

export type Item = PluginItem | FilesItem | InstallerItem;
export type ItemKind = Item['kind'];
