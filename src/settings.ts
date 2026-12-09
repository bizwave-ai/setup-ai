import { isDeepStrictEqual } from 'node:util';
import { readIfExists, trackExistingBackup, type WriteResult, writeFileAtomic } from './fs.ts';

interface HookEntry {
  type: string;
  command: string;
  args?: string[];
  timeout?: number;
}

interface HookGroup {
  matcher?: string;
  hooks: HookEntry[];
}

export interface Settings {
  hooks?: Record<string, HookGroup[]>;
  statusLine?: unknown;
  [key: string]: unknown;
}

export interface ResolvedHook {
  event: string;
  matcher?: string;
  command: string;
  timeout?: number;
  replaces?: string;
}

export interface SettingsPatch {
  hooks?: readonly ResolvedHook[];
  statusLine?: string;
  plugin?: { id: string; marketplace: { name: string; source: string } };
}

function invocation(entry: HookEntry): string {
  return [entry.command, ...(entry.args ?? [])].join(' ');
}

/** Adds the patch to a copy of `settings`; keys the patch does not name stay untouched. */
export function mergeSettings(settings: Settings, patch: SettingsPatch): Settings {
  const next = structuredClone(settings);

  for (const hook of patch.hooks ?? []) {
    next.hooks ??= {};
    let groups = next.hooks[hook.event] ?? [];

    const { replaces } = hook;
    if (replaces) {
      groups = groups
        .map((group) => ({
          ...group,
          hooks: group.hooks.filter(
            (entry) => entry.command === hook.command || !invocation(entry).includes(replaces),
          ),
        }))
        .filter((group) => group.hooks.length > 0);
    }

    const present = groups.some(
      (group) =>
        (group.matcher ?? '') === (hook.matcher ?? '') &&
        group.hooks.some((entry) => entry.command === hook.command),
    );
    if (!present) {
      const entry: HookEntry = { type: 'command', command: hook.command };
      if (hook.timeout !== undefined) entry.timeout = hook.timeout;
      groups.push(
        hook.matcher === undefined ? { hooks: [entry] } : { matcher: hook.matcher, hooks: [entry] },
      );
    }
    next.hooks[hook.event] = groups;
  }

  if (patch.statusLine !== undefined) {
    next.statusLine = { type: 'command', command: patch.statusLine };
  }
  if (patch.plugin) {
    const { id, marketplace } = patch.plugin;
    const marketplaces = (next.extraKnownMarketplaces ?? {}) as Record<
      string,
      { source?: unknown }
    >;
    const source = { source: 'github', repo: marketplace.source };
    const existing = marketplaces[marketplace.name];
    if (existing && !isDeepStrictEqual(existing.source, source)) {
      throw new Error(`Marketplace ${marketplace.name} already has a different source`);
    }
    marketplaces[marketplace.name] = existing ?? { source };
    next.extraKnownMarketplaces = marketplaces;
    const enabled = (next.enabledPlugins ?? {}) as Record<string, boolean>;
    enabled[id] = true;
    next.enabledPlugins = enabled;
  }
  return next;
}

export async function updateSettingsFile(
  path: string,
  patch: SettingsPatch,
  backups?: Set<string>,
): Promise<WriteResult> {
  const raw = await readIfExists(path);
  let current: Settings = {};
  if (raw) {
    try {
      current = JSON.parse(raw.toString('utf8')) as Settings;
    } catch (error) {
      throw new Error(`${path} is not valid JSON; fix it and run again`, { cause: error });
    }
  }

  const next = mergeSettings(current, patch);
  // Skipping the write keeps the user's own formatting when there is nothing to add.
  if (raw && isDeepStrictEqual(current, next)) {
    await trackExistingBackup(path, backups);
    return 'unchanged';
  }
  return writeFileAtomic(path, `${JSON.stringify(next, null, 2)}\n`, undefined, backups);
}
