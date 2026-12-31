import { join } from 'node:path';
import { readIfExists } from './fs.ts';
import { isItemId, referenceError } from './opp.ts';
import { type McpFinding, mcpFindings } from './requirements.ts';
import type { PlannedItem } from './selection.ts';
import { findConfigDirs } from './target.ts';
import { t } from './ui/locale.ts';
import * as p from './ui/prompts.ts';

interface Options {
  interactive: boolean;
  dryRun: boolean;
  env: NodeJS.ProcessEnv;
  retry?: boolean;
  coverage?: (entry: PlannedItem) => string;
}

/** Only collect references. Opp runs after final confirmation for the matching registration. */
export async function credentialChoices(planned: readonly PlannedItem[], options: Options) {
  const findings = await mcpFindings(planned);
  const skipped = new Set<PlannedItem>();
  const deferred = new Set<PlannedItem>();
  const references = new Map<PlannedItem, ReadonlyMap<string, string>>();
  const notes = await webFetchWarnings(findings, options.env);
  const reminders = new Set<string>();
  const result = { skipped, deferred, references, notes, reminders };
  for (const finding of findings) {
    const { entry, missing, runtime, blocking } = finding;
    if (!blocking && !(runtime && missing.length)) continue;
    const initial =
      entry.item.id === 'firecrawl' && !runtime && !finding.unreadable
        ? options.env.SETUP_AI_FIRECRAWL_REF
        : undefined;
    if (options.interactive && !options.dryRun) {
      const { action, reference } = await choose(finding, options, initial);
      if (action === 'back' || action === 'cancel' || !action)
        return { ...result, action: action ?? 'cancel' };
      if (action === 'skip') {
        skipped.add(entry);
        continue;
      }
      if (reference) references.set(entry, reference);
    } else if (initial) references.set(entry, new Map([['FIRECRAWL_API_KEY', initial]]));
    if (runtime && missing.length) {
      deferred.add(entry);
      for (const variable of missing)
        reminders.add(
          t(
            `Ustaw ${variable} przed uruchomieniem agenta.`,
            `Set ${variable} before launching the agent.`,
          ),
        );
    }
  }
  return { ...result, action: 'continue' };
}

async function webFetchWarnings(findings: McpFinding[], env: NodeJS.ProcessEnv) {
  const dirs = new Set<string>();
  for (const { entry, agent, scope } of findings) {
    if (entry.item.id !== 'firecrawl' || agent !== 'claude') continue;
    dirs.add(entry.target.dir);
    if (scope === 'project')
      for (const cfg of findConfigDirs(env)) if (cfg.agent === 'claude') dirs.add(cfg.dir);
  }
  const warnings: string[] = [];
  for (const dir of dirs) {
    for (const file of ['settings.json', 'settings.local.json']) {
      const path = join(dir, file);
      try {
        const content = await readIfExists(path);
        if (!content) continue;
        const value = JSON.parse(content.toString('utf8'))?.env?.CLAUDE_CODE_DISABLE_WEB_FETCH;
        if (['1', 'true'].includes(String(value)))
          warnings.push(
            t(
              `WebFetch jest już wyłączony w ${path}. Sprawdź ustawienie, jeśli Firecrawl nie działa.`,
              `WebFetch is already disabled in ${path}. Check this setting if Firecrawl is unavailable.`,
            ),
          );
      } catch {
        warnings.push(
          t(`Nie udało się sprawdzić WebFetch w ${path}.`, `Could not verify WebFetch in ${path}.`),
        );
      }
    }
  }
  return warnings;
}

async function choose(finding: McpFinding, options: Options, initial?: string) {
  const { entry, server, profile, agent, runtime, missing, unreadable } = finding;
  const message = [server, profile ?? agent, ...missing].join(' · ');
  const context = () =>
    [explanation(finding), options.coverage?.(entry)].filter(Boolean).join('\n');
  const choices = [];
  if (!unreadable && runtime)
    choices.push({ value: 'runtime', label: () => t('Ustaw przy uruchomieniu', 'Set at launch') });
  else if (!unreadable && missing.length > 0)
    choices.push({ value: 'opp', label: () => t('Odczytaj przez opp', 'Read via opp') });
  if (!options.retry)
    choices.push(
      { value: 'skip', label: () => t('Pomiń ten serwer', 'Skip this server') },
      { value: 'back', label: () => t('Wstecz do katalogu', 'Back to catalog') },
    );
  choices.push({ value: 'cancel', label: () => t('Anuluj', 'Cancel') });
  for (;;) {
    const action = await p.select({
      message,
      context,
      options: choices,
      escapeValue: options.retry ? 'cancel' : 'back',
    });
    if (action !== 'opp') return { action };
    const reference = new Map<string, string>();
    const variables = new Set(missing);
    for (const variable of variables) {
      const value = await p.text({
        message: () =>
          `${t('Wklej UUID wpisu z 1Password', 'Paste the 1Password item UUID')} · ${variable}`,
        initialValue: initial && isItemId(initial) ? initial : undefined,
        validate: (value) => referenceError(value.trim()),
      });
      if (!value) break;
      reference.set(variable, value.trim());
    }
    if (reference.size === variables.size) return { action, reference };
  }
}

function explanation({ entry, runtime, unreadable }: McpFinding) {
  const path = entry.target.mcpConfig;
  if (unreadable)
    return t(
      `Nie można odczytać konfiguracji MCP. Sprawdź ${path}.`,
      `Could not read the MCP configuration. Check ${path}.`,
    );
  if (runtime)
    return t(
      'Plik będzie zawierał odwołanie do zmiennej. Ustaw ją przed uruchomieniem agenta.',
      'The file will reference the variable. Set it before launching the agent.',
    );
  const url = entry.item.kind === 'mcp' ? entry.item.server.url : '';
  return t(
    `Claude zapisze klucz jawnym tekstem w ${path}. Klucz trafi do ${url}.`,
    `Claude will store the key in plaintext in ${path}. It will be sent to ${url}.`,
  );
}
