import type { Item } from '../catalog/types.ts';
import type { Target } from '../target.ts';

export type Change =
  | { type: 'mkdir'; path: string }
  | { type: 'write-file'; path: string }
  | { type: 'merge-settings'; path: string; entries: readonly string[] }
  | { type: 'compose-claude-md'; path: string; sections: readonly string[] }
  | { type: 'source-in-rc'; path: string; script: string }
  | { type: 'run'; cmd: string; args: readonly string[]; when?: string }
  | {
      type: 'register-mcp-server';
      path: string;
      name: string;
      url: string;
      secretVars: readonly string[];
    };

export type Log = (line: string, outcome?: 'unchanged' | 'info') => void;

export interface InstallContext {
  /** Explicit references for this global Claude registration only. */
  oppReferences?: ReadonlyMap<string, string>;
  log: Log;
  interactive?: boolean;
  /** Frees the terminal while a command that may prompt on it runs. */
  withTerminal?: <T>(run: () => Promise<T>) => Promise<T>;
  /** Successful plugin ids at this target and scope. Used to keep fallback rules after failures. */
  successfulPlugins?: ReadonlySet<string>;
  signal?: AbortSignal;
  /** Recovery copies of the files this run replaces; the run removes them once every item succeeded. */
  backups?: Set<string>;
}

export interface Installer<T extends Item> {
  /** What `install` would do; pure, so it backs `--dry-run` and tests. */
  plan(item: T, target: Target): Change[];
  install(item: T, target: Target, ctx: InstallContext): Promise<void>;
}

export function describeChange(
  change: Change,
  shorten = (path: string) => path,
  locale: string = 'en',
): string {
  const pl = locale === 'pl';
  switch (change.type) {
    case 'mkdir':
      return `${pl ? 'utwórz katalog' : 'create directory'} ${shorten(change.path)}`;
    case 'write-file':
      return `${pl ? 'zapisz' : 'write'} ${shorten(change.path)}`;
    case 'merge-settings':
      return `${pl ? 'scal z' : 'merge into'} ${shorten(change.path)}: ${change.entries.join(', ')}`;
    case 'compose-claude-md':
      return `${pl ? 'dodaj do' : 'add to'} ${shorten(change.path)}: ${change.sections.join(', ')}`;
    case 'source-in-rc':
      return `${pl ? 'dodaj do' : 'add to'} ${shorten(change.path)}: source ${shorten(change.script)}`;
    case 'run':
      return `${pl ? 'uruchom' : 'run'} ${[change.cmd, ...change.args].join(' ')}${change.when ? ` (${change.when})` : ''}`;
    case 'register-mcp-server': {
      const vars = change.secretVars.map((name) => `$${name}`).join(', ');
      return `${pl ? 'zarejestruj serwer MCP' : 'register MCP server'} ${change.name} (${change.url}) → ${shorten(change.path)}${vars ? ` ${pl ? 'z' : 'with'} ${vars}` : ''}`;
    }
  }
}
