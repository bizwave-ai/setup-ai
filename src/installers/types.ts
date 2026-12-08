import type { Item } from '../catalog/types.ts';
import type { Target } from '../target.ts';

export type Change =
  | { type: 'write-file'; path: string }
  | { type: 'merge-settings'; path: string; entries: readonly string[] }
  | { type: 'compose-claude-md'; path: string; sections: readonly string[] }
  | { type: 'source-in-rc'; path: string; script: string }
  | { type: 'run'; cmd: string; args: readonly string[]; when?: string }
  | { type: 'register-mcp-server'; name: string; url: string; secretVars: readonly string[] };

export type Log = (line: string) => void;

export interface InstallContext {
  log: Log;
  interactive?: boolean;
  signal?: AbortSignal;
  /** Recovery copies of the files this run replaces; the run removes them once every item succeeded. */
  backups?: Set<string>;
}

export interface Installer<T extends Item> {
  /** What `install` would do; pure, so it backs `--dry-run` and tests. */
  plan(item: T, target: Target): Change[];
  install(item: T, target: Target, ctx: InstallContext): Promise<void>;
}

export function describeChange(change: Change, shorten = (path: string) => path): string {
  switch (change.type) {
    case 'write-file':
      return `write ${shorten(change.path)}`;
    case 'merge-settings':
      return `merge into ${shorten(change.path)}: ${change.entries.join(', ')}`;
    case 'compose-claude-md':
      return `add to ${shorten(change.path)}: ${change.sections.join(', ')}`;
    case 'source-in-rc':
      return `add to ${shorten(change.path)}: source ${shorten(change.script)}`;
    case 'run':
      return `run ${[change.cmd, ...change.args].join(' ')}${change.when ? ` (${change.when})` : ''}`;
    case 'register-mcp-server': {
      const vars = change.secretVars.map((name) => `$${name}`).join(', ');
      return `register MCP server ${change.name} (${change.url})${vars ? ` with ${vars}` : ''}`;
    }
  }
}
