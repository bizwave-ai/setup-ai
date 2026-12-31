import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { Agent, Scope } from './catalog/types.ts';
import { BROWSER_RUNTIME } from './dependencies.ts';
import { credentialExclusions, isComplete, type Results } from './execution.ts';
import { inspectMcp } from './installers/mcp.ts';
import type { PlannedItem } from './selection.ts';
import { findConfigDirs, globalTarget, sharesInstructions } from './target.ts';
import { t } from './ui/locale.ts';

export function available(name: string, env: NodeJS.ProcessEnv) {
  const extensions =
    process.platform === 'win32' ? (env.PATHEXT ?? '.CMD;.EXE;.BAT').split(';') : [''];
  return (env.PATH ?? process.env.PATH ?? '').split(delimiter).some((dir) =>
    extensions.some((ext) => {
      if (!dir) return false;
      try {
        accessSync(join(dir, name + ext), constants.X_OK);
        return true;
      } catch {
        return false;
      }
    }),
  );
}

export interface McpFinding {
  entry: PlannedItem;
  server: string;
  agent: Agent;
  profile?: string;
  scope: Scope;
  missing: string[];
  registered: boolean;
  conflict: boolean;
  unreadable: boolean;
  runtime: boolean;
  blocking: boolean;
}

export async function mcpFindings(planned: readonly PlannedItem[]): Promise<McpFinding[]> {
  const findings: McpFinding[] = [];
  for (const entry of planned) {
    const { item, target } = entry;
    if (item.kind !== 'mcp') continue;
    const { agent, scope, name: profile } = target;
    const runtime = agent !== 'claude' || scope === 'project';
    const state = await inspectMcp(item, target).then(
      (result) => ({ ...result, unreadable: false }),
      () => ({ missing: [], registered: false, conflict: false, unreadable: true }),
    );
    findings.push({
      entry,
      server: item.server.name,
      agent,
      profile,
      scope,
      runtime,
      ...state,
      blocking: state.unreadable || (!runtime && !state.registered && state.missing.length > 0),
    });
  }
  return findings;
}

export async function requirements(
  planned: readonly PlannedItem[],
  env: NodeJS.ProcessEnv,
  references?: ReadonlyMap<PlannedItem, ReadonlyMap<string, string>>,
) {
  const notes = new Set<string>();
  const selected = (id: string) => planned.some(({ item }) => item.id === id);
  if (selected('1password-rule') && !selected('security-hooks'))
    notes.add(
      t(
        'One Password Service Account — nie wybrano hooków ochronnych.',
        'One Password Service Account — protection hooks are not selected.',
      ),
    );
  if (selected(BROWSER_RUNTIME))
    notes.add(
      t(
        'Agent Browser może pobrać Chromium do katalogu użytkownika (kilkaset MB).',
        'Agent Browser may download Chromium into your home directory (several hundred MB).',
      ),
    );
  for (const finding of await mcpFindings(planned))
    for (const note of mcpFindingNotes(finding, env, references?.has(finding.entry) ?? false))
      notes.add(note);
  if (selected('firecrawl') && selected('claude-no-web-fetch'))
    notes.add(
      t(
        'WebFetch będzie wyłączony w Claude. Jeśli Firecrawl nie zadziała, ta metoda awaryjna będzie niedostępna.',
        'WebFetch will be disabled in Claude. It cannot serve as a fallback if Firecrawl fails.',
      ),
    );
  return [...notes];
}

function mcpFindingNotes(
  { entry, server, profile, agent, missing, registered, conflict, runtime, unreadable }: McpFinding,
  env: NodeJS.ProcessEnv,
  hasReference: boolean,
): string[] {
  const label = `${server} · ${profile ?? agent}`;
  if (unreadable)
    return [
      label +
        t(
          ' — sprawdź konfigurację MCP. Nie udało się jej odczytać.',
          ' — could not read MCP configuration. Check the file.',
        ),
    ];

  const notes: string[] = [];
  if (conflict)
    notes.push(
      label +
        t(
          ' — inny URL w konfiguracji. Rejestracja zmieni adres.',
          ' — existing URL differs. Registration will change it.',
        ),
    );

  const vars = missing.join(', ');
  const usesEnv =
    entry.item.kind === 'mcp' &&
    Object.values(entry.item.server.headers ?? {}).some((spec) => process.env[spec.env]?.trim());
  if (hasReference || (!runtime && usesEnv && !missing.length)) {
    notes.push(
      label +
        t(
          ' — Claude zapisze klucz jawnym tekstem w ',
          ' — Claude will store the key in plaintext in ',
        ) +
        entry.target.mcpConfig,
    );
  } else if (missing.length && (runtime || !registered)) {
    notes.push(
      label +
        ' — ' +
        (runtime
          ? t(`ustaw ${vars} przed uruchomieniem.`, `set ${vars} before launch.`)
          : t(
              `brak ${vars}. Rejestracja i zależne reguły są zablokowane.`,
              `missing ${vars}. Registration and dependent rules are blocked.`,
            )),
    );
  }

  if (!runtime && !registered && !available('claude', env))
    notes.push(
      t(
        'Brak Claude Code w PATH. Rejestracja MCP wymaga CLI.',
        'Claude Code is missing from PATH. Registering MCP requires the CLI.',
      ),
    );
  return notes;
}

/** Unselected CCS profiles can still read the same instructions. Inspect them without registering servers. */
export async function sharedProfileBlockers(
  planned: readonly PlannedItem[],
  env: NodeJS.ProcessEnv,
) {
  const blocks = new Map<PlannedItem, string>();
  const servers = planned.filter(
    (e) => e.item.id === 'firecrawl' && e.target.scope === 'global' && e.target.agent === 'claude',
  );
  const item = servers[0]?.item;
  if (item?.kind !== 'mcp') return blocks;
  const otherProfiles = findConfigDirs(env).filter(
    (c) => c.agent === 'claude' && !servers.some((s) => s.target.dir === c.dir),
  );
  for (const entry of planned) {
    if (
      entry.target.scope !== 'global' ||
      !['web-search-rule', 'claude-no-web-fetch'].includes(entry.item.id) ||
      entry.target.agent !== 'claude'
    )
      continue;
    const names = [];
    for (const config of otherProfiles) {
      if (!sharesInstructions(config.dir, entry.target.dir)) continue;
      try {
        const { registered } = await inspectMcp(
          item,
          globalTarget(config, entry.target.projectDir),
        );
        if (registered) continue;
      } catch {
        /* A broken file cannot confirm a matching registration. */
      }
      names.push(config.name);
    }
    if (names.length)
      blocks.set(
        entry,
        t(
          `Nie potwierdzono Firecrawl w profilach współdzielących instrukcje: ${names.join(', ')}.`,
          `Firecrawl not verified in profiles sharing instructions: ${names.join(', ')}.`,
        ),
      );
  }
  return blocks;
}

/** A user may have edited or removed a successful registration while correcting a failed rule. */
export async function installationBlockers(
  planned: readonly PlannedItem[],
  env: NodeJS.ProcessEnv,
  results: Results,
) {
  const blockers = await sharedProfileBlockers(planned, env);
  if (!results.size) return blockers;
  const previous = planned.filter(
    (entry) => entry.item.id === 'firecrawl' && isComplete(results.get(entry)),
  );
  for (const finding of await mcpFindings(previous)) {
    if (finding.registered && (!finding.runtime || !finding.missing.length)) continue;
    const provider = new Set([finding.entry]);
    const affected = finding.registered
      ? credentialExclusions(planned, new Set(), provider)
      : credentialExclusions(planned, provider, new Set());
    for (const entry of affected) {
      if (isComplete(results.get(entry))) continue;
      blockers.set(
        entry,
        t(
          'Sprawdź rejestrację i klucz Firecrawl dla ',
          'Check the Firecrawl registration and key for ',
        ) + (finding.profile ?? finding.agent),
      );
    }
  }
  return blockers;
}
