import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import { capture } from './exec.ts';
import { readIfExists } from './fs.ts';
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

async function collegiumRequirements(env: NodeJS.ProcessEnv, planned: readonly PlannedItem[]) {
  const notes = [
    t(
      'Collegium wymaga włączonych mods w Claude Code. Po instalacji wybierz /plugin configure collegium. Włączenie delegowania przekazuje kod dostawcy wybranego modelu.',
      'Collegium requires Claude Code mods. Use /plugin configure collegium after installation. Enabling delegation sends code to the selected model provider.',
    ),
  ];
  const targets = planned.filter((e) => e.item.id === 'collegium').map((e) => e.target);
  const dirs = new Set(targets.map((target) => target.dir));
  if (targets.some((t) => t.scope === 'project')) dirs.add(findConfigDirs(env)[0]?.dir ?? '');
  for (const dir of dirs) {
    if (!dir) continue;
    for (const file of ['settings.json', 'settings.local.json', 'managed-settings.json']) {
      const path = join(dir, file);
      try {
        const content = await readIfExists(path);
        if (!content) continue;
        const settings = JSON.parse(content.toString('utf8'));
        if (settings.disableAllHooks === true || settings.allowManagedModsOnly === true)
          notes.push(
            t(
              `Sprawdź ${path}. Ograniczenia mods lub hooków mogą blokować Collegium.`,
              `Check ${path}. Mod or hook restrictions can block Collegium.`,
            ),
          );
      } catch {
        notes.push(
          t(
            `Nie udało się sprawdzić ustawień mods w ${path}.`,
            `Could not inspect mod settings in ${path}.`,
          ),
        );
      }
    }
  }
  if (!['codex', 'omp'].some((cmd) => available(cmd, env)))
    notes.push(
      t(
        'Brak Codexa i OMP w PATH. Collegium wymaga przynajmniej jednego z nich.',
        'Collegium needs either codex or omp on PATH.',
      ),
    );
  try {
    const version = await capture(
      { cmd: 'claude', args: ['--version'] },
      { nodePath: false, env: { ...env, ...targets[0]?.env }, signal: AbortSignal.timeout(3000) },
    );
    const match = version.match(/(\d+)\.(\d+)\.(\d+)/);
    if (!match) throw new Error();
    const major = Number(match[1]),
      minor = Number(match[2]),
      patch = Number(match[3]);
    if (major < 2 || (major === 2 && (minor < 1 || (minor === 1 && patch < 327))))
      notes.push(
        t(
          'Zaktualizuj Claude Code do co najmniej 2.1.327.',
          'Update Claude Code to 2.1.327 or later.',
        ),
      );
  } catch {
    notes.push(
      t(
        'Nie udało się potwierdzić wersji Claude Code (wymagana 2.1.327+).',
        'Could not verify Claude Code version (requires 2.1.327+).',
      ),
    );
  }
  return notes;
}

export async function requirements(planned: readonly PlannedItem[], env: NodeJS.ProcessEnv) {
  const notes = new Set<string>();
  const selected = (id: string) => planned.some(({ item }) => item.id === id);
  if (selected('1password-rule') && !selected('security-hooks'))
    notes.add(
      t(
        'One Password Service Account — nie wybrano hooków ochronnych.',
        'One Password Service Account — protection hooks are not selected.',
      ),
    );
  if (selected('agent-browser-runtime'))
    notes.add(
      t(
        'Agent Browser może pobrać Chromium do katalogu użytkownika (kilkaset MB).',
        'Agent Browser may download Chromium into your home directory (several hundred MB).',
      ),
    );
  if (selected('collegium'))
    for (const note of await collegiumRequirements(env, planned)) notes.add(note);
  for (const { item, target } of planned) {
    if (item.kind !== 'mcp') continue;
    const claudeUser = target.agent === 'claude' && target.scope === 'global';
    const label = `${item.server.name} · ${target.name ?? target.agent}`;
    try {
      const { missing, conflict, registered } = await inspectMcp(item, target);
      if (conflict)
        notes.add(
          label +
            t(
              ' — inny URL w konfiguracji. Rejestracja zmieni adres.',
              ' — existing URL differs. Registration will change it.',
            ),
        );
      if (missing.length && !(claudeUser && registered)) {
        const vars = missing.join(', ');
        notes.add(
          label +
            ' — ' +
            (claudeUser
              ? t(
                  `brak ${vars}. Rejestracja i zależne reguły są zablokowane.`,
                  `missing ${vars}. Registration and dependent rules are blocked.`,
                )
              : t(`ustaw ${vars} przed uruchomieniem.`, `set ${vars} before launch.`)),
        );
      }
      if (claudeUser && !registered && !available('claude', env))
        notes.add(
          t(
            'Brak Claude Code w PATH. Rejestracja MCP wymaga CLI.',
            'Claude Code is missing from PATH. Registering MCP requires the CLI.',
          ),
        );
    } catch {
      notes.add(
        label +
          t(
            ' — sprawdź konfigurację MCP. Nie udało się jej odczytać.',
            ' — could not read MCP configuration. Check the file.',
          ),
      );
    }
  }
  if (selected('firecrawl') && selected('claude-no-web-fetch'))
    notes.add(
      t(
        'WebFetch będzie wyłączony w Claude. Jeśli Firecrawl nie zadziała, ta metoda awaryjna będzie niedostępna.',
        'WebFetch will be disabled in Claude. It cannot serve as a fallback if Firecrawl fails.',
      ),
    );
  return [...notes];
}

/** Unselected CCS profiles can still read the same instructions. Inspect them without registering servers. */
export async function uncheckedReaders(planned: readonly PlannedItem[], env: NodeJS.ProcessEnv) {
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
