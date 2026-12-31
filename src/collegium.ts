import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { answered } from './answers.ts';
import {
  BACKENDS,
  type Backend,
  type BackendValues,
  COLLEGIUM_PLUGIN,
  type CollegiumPlan,
  savedCollegium,
} from './collegium-settings.ts';
import { capture } from './exec.ts';
import { readIfExists } from './fs.ts';
import { available } from './requirements.ts';
import type { PlannedItem } from './selection.ts';
import { filesDir, findConfigDirs, type Target } from './target.ts';
import { t } from './ui/locale.ts';
import * as p from './ui/prompts.ts';

type Choice = 'on' | 'off';
const MIN_CLAUDE_VERSION = [2, 1, 327] as const;

interface Flags {
  collegiumCodex?: Choice;
  collegiumOmp?: Choice;
}

export async function configureCollegium(
  planned: readonly PlannedItem[],
  env: NodeJS.ProcessEnv,
  interactive: boolean,
  flags: Flags = {},
) {
  const notices: string[] = [];
  for (const entry of planned) {
    const { item, target } = entry;
    if (item.kind !== 'plugin' || item.id !== 'collegium' || target.agent !== 'claude') continue;
    const { existing, issues } = await inspect(target, env);
    const profile = profileName(target);
    const plan: CollegiumPlan = { changes: {}, pending: {} };
    const info = [
      t('Collegium wymaga włączonych mods w Claude Code.', 'Collegium requires Claude Code mods.'),
      ...issues,
    ];
    const context = [...info];
    for (const key of BACKENDS) {
      const current = existing[key];
      const missing = !available(key, env);
      const note = missing ? t(`Brak ${key} w PATH.`, `${key} missing from PATH.`) : '';
      if (note) context.push(note);
      const flag = key === 'codex' ? flags.collegiumCodex : flags.collegiumOmp;
      const choice =
        flag ??
        (interactive ? await askBackendConsent(key, profile, current, [note, ...info]) : 'keep');
      if (choice === 'on' && !current) context.push(warning(key));
      recordChoice(plan, key, { choice, current, canEnable: !missing, canSave: !issues.length });
    }
    entry.item = { ...item, collegium: plan };
    notices.push(`Collegium · ${profile} — ${context.join(' ')}`, ...collegiumActions([entry]));
  }
  return notices;
}

async function askBackendConsent(
  key: Backend,
  profile: string,
  current: boolean | undefined,
  notes: readonly string[],
): Promise<Choice | 'keep'> {
  return answered(
    await p.select<Choice | 'keep'>({
      message: () =>
        t(
          `Collegium · ${profile} · delegowanie do ${key}`,
          `Collegium · ${profile} · delegate to ${key}`,
        ),
      context: () => [warning(key), ...notes].filter(Boolean).join('\n'),
      initialValue: 'keep',
      options: [
        {
          value: 'keep',
          label: () =>
            current === undefined
              ? t('Ustaw później', 'Set up later')
              : t(`Zachowaj (${current ? 'wł.' : 'wył.'})`, `Keep (${current ? 'on' : 'off'})`),
        },
        { value: 'off', label: () => t('Wyłącz', 'Disable') },
        { value: 'on', label: () => t('Zezwól', 'Allow') },
      ],
    }),
  );
}

interface BackendChoice {
  choice: Choice | 'keep';
  current: boolean | undefined;
  canEnable: boolean;
  canSave: boolean;
}

/** Sorts a choice into what setup saves itself and what the user has to configure by hand. */
function recordChoice(
  { changes, pending }: CollegiumPlan,
  key: Backend,
  { choice, current, canEnable, canSave }: BackendChoice,
) {
  if (choice === 'keep') {
    if (current === undefined) pending[key] = 'later';
    return;
  }
  const enable = choice === 'on';
  if (current === enable) return;
  if (canSave && (!enable || canEnable)) changes[key] = enable;
  else pending[key] = enable;
}

/** Where an organization deploys the settings a user cannot override. */
function managedSettingsDir(platform = process.platform): string {
  if (platform === 'darwin') return '/Library/Application Support/ClaudeCode';
  if (platform === 'win32') return 'C:\\Program Files\\ClaudeCode';
  return '/etc/claude-code';
}

async function inspect(target: Target, env: NodeJS.ProcessEnv) {
  const dir = target.scope === 'global' ? target.dir : (findConfigDirs(env)[0]?.dir ?? '');
  const issues: string[] = [];
  let existing: BackendValues = {};
  try {
    existing = await savedCollegium(dir);
    for (const folder of new Set([dir, target.dir, managedSettingsDir()]))
      for (const name of ['settings.json', 'settings.local.json', 'managed-settings.json'])
        issues.push(...(await settingsIssues(join(folder, name))));
    if (target.scope === 'global') issues.push(...sharedProfileIssue(dir, env));
  } catch {
    issues.push(t('Nie udało się odczytać ustawień Claude.', 'Could not read Claude settings.'));
  }
  issues.push(...(await cliIssues({ ...env, ...target.env })));
  // Even with --scope project, Claude saves --config in the user's settings.
  if (target.scope === 'project')
    issues.push(
      t(
        'Claude zapisuje te zgody dla całego profilu. W projekcie przygotujemy tylko instrukcję ręczną.',
        'Claude saves consent for the whole profile. Project setup will only provide manual instructions.',
      ),
    );
  return { existing, issues };
}

async function settingsIssues(path: string): Promise<string[]> {
  const raw = await readIfExists(path);
  if (!raw) return [];
  const settings = JSON.parse(raw.toString());
  if (settings.disableAllHooks !== true && settings.allowManagedModsOnly !== true) return [];
  return [
    t(
      `Sprawdź ograniczenia mods i hooków w ${path}.`,
      `Check mod and hook restrictions in ${path}.`,
    ),
  ];
}

function sharedProfileIssue(dir: string, env: NodeJS.ProcessEnv): string[] {
  const settings = lstatSync(join(dir, 'settings.json'), { throwIfNoEntry: false });
  const sharesSettings =
    settings?.isSymbolicLink() ||
    (settings?.nlink ?? 0) > 1 ||
    findConfigDirs(env).some(
      (cfg) => cfg.agent === 'claude' && cfg.dir !== dir && filesDir(cfg.dir) === filesDir(dir),
    );
  return sharesSettings
    ? [
        t(
          'Profil ma współdzielone ustawienia.',
          'This profile shares settings with other profiles.',
        ),
      ]
    : [];
}

async function cliIssues(env: NodeJS.ProcessEnv): Promise<string[]> {
  const issues: string[] = [];
  const options = { nodePath: false, env, signal: AbortSignal.timeout(3000) };
  try {
    const version = await capture({ cmd: 'claude', args: ['--version'] }, options);
    const match = version.match(/(\d+)\.(\d+)\.(\d+)/);
    if (!match) throw new Error();
    const parts = match.slice(1).map(Number);
    const differing = MIN_CLAUDE_VERSION.findIndex((minimum, i) => parts[i] !== minimum);
    const isOutdated =
      differing >= 0 && (parts[differing] ?? 0) < (MIN_CLAUDE_VERSION[differing] ?? 0);
    if (isOutdated)
      issues.push(
        t(
          'Zaktualizuj Claude Code do 2.1.327 lub nowszej wersji.',
          'Update Claude Code to 2.1.327 or later.',
        ),
      );
    const help = await capture({ cmd: 'claude', args: ['plugin', 'install', '--help'] }, options);
    if (!help.includes('--config '))
      issues.push(t('Claude CLI nie obsługuje --config.', 'Claude CLI lacks --config support.'));
  } catch {
    issues.push(
      t(
        'Sprawdź Claude Code 2.1.327+ i obsługę --config.',
        'Check Claude Code 2.1.327+ and --config support.',
      ),
    );
  }
  return issues;
}

function profileName(target: Target) {
  return target.scope === 'project' ? t('projekt', 'project') : (target.name ?? target.dir);
}

function warning(key: Backend) {
  return key === 'codex'
    ? t('Codex wysyła zadanie i kod do OpenAI.', 'Codex sends the task and code to OpenAI.')
    : t(
        'OMP wysyła kod do dostawcy modelu. Przy zapisie może wykonać dowolne polecenie bez piaskownicy.',
        'OMP sends code to its model provider. Write runs can execute arbitrary commands without a sandbox.',
      );
}

export function collegiumActions(entries: readonly PlannedItem[]) {
  return entries.flatMap(({ item, target }) => {
    if (item.kind !== 'plugin' || !item.collegium || !Object.keys(item.collegium.pending).length)
      return [];
    const choices = Object.entries(item.collegium.pending)
      .map(([key, value]) => (value === 'later' ? key : `${key}=${value}`))
      .join(', ');
    return [
      `Collegium · ${profileName(target)} — ${t('w Claude Code uruchom', 'in Claude Code run')} /plugin configure ${COLLEGIUM_PLUGIN} · ${choices}`,
    ];
  });
}
