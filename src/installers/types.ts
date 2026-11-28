import type { Item } from '../catalog/types.ts';
import type { Target } from '../target.ts';

export type Change =
  | { type: 'write-file'; path: string }
  | { type: 'merge-settings'; path: string; entries: readonly string[] }
  | { type: 'compose-claude-md'; path: string; sections: readonly string[] }
  | { type: 'run'; cmd: string; args: readonly string[] }
  | { type: 'remove-file'; path: string }
  | { type: 'patch-mcp-server'; name: string; fields: readonly string[] };

export type Log = (line: string) => void;

export interface InstallContext {
  log: Log;
  signal?: AbortSignal;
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
    case 'run':
      return `run ${[change.cmd, ...change.args].join(' ')}`;
    case 'remove-file':
      return `remove ${shorten(change.path)} if present`;
    case 'patch-mcp-server':
      return `set ${change.fields.join(', ')} on MCP server ${change.name}`;
  }
}
