export type Scope = 'project' | 'global';

export type Agent = 'claude' | 'codex' | 'omp';

export type CategoryId =
  | 'engineering-rules'
  | 'engineering-plugins'
  | 'process-flow'
  | 'context-saving'
  | 'tool-call-hygiene'
  | 'code-search'
  | 'mcp-servers'
  | 'skills'
  | 'security-hooks'
  | 'conveniences'
  | 'output-style'
  | 'event-logger'
  | 'claude-settings'
  /** User-provided items eligible for global setup. */
  | 'personal';

export interface Category {
  id: CategoryId;
  label: string;
  hint: string;
  /** Left out of the default selection, so a quiet run installs it only when asked. */
  optIn?: boolean;
  /** The default global selection, preselected in the prompt; it changes no placement rule. */
  recommendedScope?: Scope;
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
  /** Scopes that support installing this item. */
  scopes: readonly Scope[];
  /** Omit from the default selection, even when its category is selected. */
  optIn?: boolean;
  /** Operating systems the item works on; all when omitted. */
  platforms?: readonly NodeJS.Platform[];
  /** Supported agents for global setup and portable project instructions; defaults to Claude. */
  agents?: readonly Agent[];
  /** A category that must be selected too, such as the plugins a rule calls. */
  requires?: CategoryId;
  /** The id of the item this one installs with, in the same scope; it cannot be picked on its own. */
  partOf?: string;
}

export interface PluginItem extends ItemBase {
  collegium?: import('../collegium.ts').CollegiumPlan;
  kind: 'plugin';
  plugin: string;
  marketplace: { name: string; source: string };
}

export interface FilesItem extends ItemBase {
  projectOpCommands?: readonly string[];
  directories?: readonly string[];
  kind: 'files';
  /** Paths inside `payload/`, which mirrors the layout of a Claude config dir. */
  files: readonly string[];
  /** Entries of `files` that Claude skips when the run installs the plugin with that id in the same scope. */
  coveredByPlugin?: readonly PluginCoverage[];
  /** CLAUDE.md sections: fragments inside `payload/claude-md/`, absolute paths to the user's own, or text built from their answers. */
  claudeMd?: readonly ClaudeMdSource[];
  /**
   * Paths inside `payload/` for executables installed once in the user's bin dir. The item needs
   * the first; the others are extras, skipped when the user has their own command by that name.
   */
  bundledCommands?: readonly string[];
  hooks?: readonly HookSpec[];
  statusLine?: { script: string };
  /** Keys set in Claude's `settings.json` where the item installs, `env` included; never secrets, since the plan shows them. */
  settings?: Readonly<Record<string, unknown>>;
}

export interface PluginCoverage {
  file: string;
  plugin: string;
}

export type ClaudeMdSource = string | { id: string; text: string };

export interface InstallerItem extends ItemBase {
  kind: 'installer';
  /** Succeeds when the tool is already installed, so `install` is skipped. */
  detect: Command;
  install: Command;
  /** Runs after the tool is found or installed, on every run. */
  postInstall?: readonly Command[];
}

export interface McpHeader {
  /** Environment variable that holds the value when setup-ai runs; never written to the plan or logs. */
  env: string;
  prefix?: string;
  /** Leave the header out when the variable is unset, for servers usable without a key. */
  optional?: boolean;
}

export interface McpServer {
  name: string;
  url: string;
  headers?: Readonly<Record<string, McpHeader>>;
}

/** A user-scope HTTP MCP server. */
export interface McpItem extends ItemBase {
  kind: 'mcp';
  server: McpServer;
}

/** A skill installed with the `skills` CLI. */
export interface SkillItem extends ItemBase {
  kind: 'skill';
  /** A GitHub `owner/repo` or URL holding the skill. */
  source: string;
  skill: string;
}

/** A script written once per machine and sourced from the user's shell startup file. */
export interface ShellInitItem extends ItemBase {
  kind: 'shell-init';
  /** Absolute path of the script. */
  script: string;
  content: string;
  /** Absolute path of the startup file that sources the script. */
  rcFile: string;
}

export type Item = PluginItem | FilesItem | InstallerItem | McpItem | SkillItem | ShellInitItem;
export type ItemKind = Item['kind'];
