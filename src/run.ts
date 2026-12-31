import { existsSync, lstatSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, sep } from 'node:path';
import {
  type AnswerDraft,
  answered,
  answerFiles,
  commitAnswerDraft,
  createAnswerDraft,
  type InterviewTopic,
} from './answers.ts';
import { ALL_AGENTS, CATEGORIES } from './catalog/catalog.ts';
import type { Agent, CategoryId, FilesItem, Item, Scope } from './catalog/types.ts';
import { updateClaudeMd } from './claude-md.ts';
import { collegiumActions, configureCollegium } from './collegium.ts';
import {
  withAnswers,
  withModelSettings,
  withPersonalSection,
  withProjectAnswers,
} from './configure-answers.ts';
import { credentialChoices } from './credentials.ts';
import {
  detectMachine,
  EMBEDDING_MODELS,
  type EmbeddingChoice,
  embeddingChoiceFor,
  type Machine,
  recommendModel,
  setModelCommand,
} from './embedding.ts';
import { messageOf } from './errors.ts';
import {
  cleanDiagnostic,
  credentialExclusions,
  execute,
  isComplete,
  type Results,
} from './execution.ts';
import { removeInstallBackups, writeFileAtomic } from './fs.ts';
import { checkAgentBrowser } from './installers/agent-browser.ts';
import { installItem, planItem } from './installers/index.ts';
import { logWrite } from './installers/messages.ts';
import { type Change, describeChange } from './installers/types.ts';
import type { Interviewer } from './interview.ts';
import type { EffortLevel, MainModel, ModelAlias } from './models.ts';
import { assertProjectWrites } from './project-boundary.ts';
import { PROJECT_IMPORT_SECTION, sharedProjectLayout } from './project-instructions.ts';
import { type ReportNotes, report } from './report.ts';
import { installationBlockers, requirements, sharedProfileBlockers } from './requirements.ts';
import {
  consumersOf,
  PERSONAL_SECTION,
  type PlacementOptions,
  type PlannedItem,
  placementChoices,
  type Selection,
  usesLegacyTestWriting,
  validatePlacement,
} from './selection.ts';
import { isHomeDir, PAYLOAD_DIR, type Target } from './target.ts';
import { copy } from './ui/copy.ts';
import { t } from './ui/locale.ts';
import * as p from './ui/prompts.ts';
import { installProgress, withPlainTerminal } from './ui/session.ts';
import { pick } from './ui/wizard.ts';

export interface ModelFlags {
  model?: MainModel;
  subagentModel?: ModelAlias;
  /** Applies to every model the choices use. */
  effort?: EffortLevel;
}

export interface RunOptions extends PlacementOptions {
  collegiumCodex?: 'on' | 'off';
  collegiumOmp?: 'on' | 'off';
  interactive: boolean;
  dryRun: boolean;
  only?: readonly CategoryId[];
  rules?: readonly string[];
  global?: readonly CategoryId[];
  instances?: readonly string[];
  personal?: readonly Item[];
  /** zvec-grep model; recommended for this machine when omitted. */
  embedding?: string;
  /** Storage for personal answers. Project interviews use only in-memory answers. */
  answersDir?: string;
  /** Topics to ask about again even when their answers exist. */
  reinterview?: readonly InterviewTopic[];
  /** Stands in for `claude -p` in both Claude interviews. */
  interviewer?: Interviewer;
  signal?: AbortSignal;
  /** Model choices from flags, set over the saved ones without asking. */
  models?: ModelFlags;
  projectDir: string;
  env?: NodeJS.ProcessEnv;
  machine?: Machine;
}

function personalSection(path: string): FilesItem {
  return {
    kind: 'files',
    id: PERSONAL_SECTION,
    category: 'personal',
    label: 'Your personal CLAUDE.md section',
    scopes: ['global'],
    agents: ALL_AGENTS,
    files: [],
    claudeMd: [path],
  };
}

async function chooseEmbedding(options: RunOptions, machine: Machine): Promise<EmbeddingChoice> {
  if (options.embedding) {
    return embeddingChoiceFor(options.embedding, machine);
  }
  if (!options.interactive) {
    // Assumes non-English text, so a quiet run never picks an English-only model on a roomy machine.
    const recommended = recommendModel(machine, true);
    p.log.info(`zvec-grep model: ${recommended.model} (${recommended.why})`);
    return recommended;
  }
  const multilingual = answered(
    await p.confirm({
      message: t(
        'Czy w repozytoriach jest tekst w językach innych niż angielski?',
        'Do your repositories hold non-English text (comments, docs, identifiers)?',
      ),
    }),
  );
  const recommended = recommendModel(machine, multilingual);
  const model = answered(
    await p.select<string>({
      message: t(
        `Którego modelu ma użyć zvec-grep? Zalecany jest ${recommended.model}.`,
        `Which embedding model should zvec-grep use? Recommended: ${recommended.model}, because ${recommended.why}.`,
      ),
      options: EMBEDDING_MODELS.map(({ model, hint }) => ({
        value: model,
        label:
          model === recommended.model ? t(`${model} (zalecany)`, `${model} (recommended)`) : model,
        hint,
      })),
      initialValue: recommended.model,
    }),
  );
  return embeddingChoiceFor(model, machine);
}

const DEFAULT_CATEGORIES: readonly CategoryId[] = CATEGORIES.filter((c) => !c.optIn).map(
  (c) => c.id,
);
const RECOMMENDED_GLOBAL: readonly CategoryId[] = CATEGORIES.filter(
  (c) => c.recommendedScope === 'global',
).map((c) => c.id);

function shortener(projectDir: string): (path: string) => string {
  const home = homedir();
  return (path) => {
    if (path.startsWith(projectDir + sep)) return `.${path.slice(projectDir.length)}`;
    if (path.startsWith(home + sep)) return `~${path.slice(home.length)}`;
    return path;
  };
}

const scopeLabel = (scope: Scope) => t(scope === 'project' ? 'projekt' : 'globalnie', scope);
function itemLabel(item: Item) {
  const batches: Record<string, string> = {
    'engineering-rules': 'Reguły inżynierskie',
    'context-rules': 'Reguły kontekstu',
    'web-search-rule': 'Wyszukiwanie przez Firecrawl',
    'op-functions': 'Polecenia 1Password',
    'test-writing': 'test-writing: praktyki testów automatycznych',
  };
  return t(copy[item.id]?.[0] ?? batches[item.id] ?? item.label, item.label);
}
const targetLabel = (target: Target) =>
  target.name ? `${scopeLabel(target.scope)}: ${target.name}` : scopeLabel(target.scope);

function plannedChanges({ item, target, commandCopies }: PlannedItem, platform: NodeJS.Platform) {
  const copies: Change[] = (commandCopies ?? []).map(({ path }) => ({ type: 'write-file', path }));
  return [...copies, ...planItem(item, target, platform)];
}

async function choosePlacement(
  options: RunOptions,
  env: NodeJS.ProcessEnv,
  machine: Machine,
  previous?: Selection,
) {
  const personalPath = options.answersDir && answerFiles(options.answersDir).personal;
  const personalExists = Boolean(personalPath && existsSync(personalPath));
  const canOfferPersonal = personalExists || (options.interactive && !options.dryRun);
  const personalDocument =
    personalPath && canOfferPersonal ? personalSection(personalPath) : undefined;
  let selection: Selection = previous ?? {
    ...options,
    categories: options.only ?? DEFAULT_CATEGORIES,
    global: options.global ?? RECOMMENDED_GLOBAL,
  };
  validatePlacement(selection, selection.personal);
  const probeBrowser =
    options.interactive ||
    options.globalItems?.includes('agent-browser') ||
    options.projectItems?.includes('agent-browser') ||
    (options.projectItems === undefined &&
      (options.only ?? DEFAULT_CATEGORIES).includes('skills') &&
      options.scope === 'project');
  const readiness = probeBrowser
    ? { agentBrowser: await checkAgentBrowser(env, options.signal) }
    : {};
  if (options.interactive) {
    selection = await pick(
      {
        selection,
        projectDir: options.projectDir,
        env,
        platform: machine.platform,
        personalDocument,
        personalExists,
        readiness,
      },
      { startAtCatalog: !!previous },
    );
    p.log.info(selection.agents?.join(', ') ?? '');
    if (selection.globalItems?.length)
      p.log.info(`${t('Globalnie', 'Global')} · ${selection.globalItems.join(', ')}`);
    if (selection.projectItems?.length)
      p.log.info(`${t('Projekt', 'Project')} · ${selection.projectItems.join(', ')}`);
  }
  return {
    ...placementChoices(
      selection,
      options.projectDir,
      env,
      machine.platform,
      personalDocument,
      readiness,
    ),
    selection,
  };
}

type CommandCopy = NonNullable<PlannedItem['commandCopies']>[number];

async function installBundledCommands(
  [required, ...extras]: readonly CommandCopy[],
  backups: Set<string>,
): Promise<void> {
  if (!required) return;
  if (await isUnmanagedCommand(required.path)) {
    throw new Error(
      t(
        `Nie nadpiszę własnego polecenia w ${required.path}`,
        `Not overwriting an unmanaged command at ${required.path}`,
      ),
    );
  }
  await writeBundledCommand(required, backups);

  for (const extra of extras) {
    if (await isUnmanagedCommand(extra.path)) {
      p.log.warn(
        t(
          `Zachowano istniejące polecenie w ${extra.path}`,
          `Skipped ${basename(extra.path)}: keeping your own command at ${extra.path}`,
        ),
      );
    } else {
      await writeBundledCommand(extra, backups);
    }
  }
}

async function isUnmanagedCommand(path: string): Promise<boolean> {
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (!existing) return false;
  const managedMarker = `\n# Managed by setup-ai: ${basename(path)}\n`;
  return !existing.isFile() || !isManagedBy(await readFile(path, 'utf8'), managedMarker);
}

async function writeBundledCommand(
  { from, path }: CommandCopy,
  backups: Set<string>,
): Promise<void> {
  const content = await readFile(new URL(from, PAYLOAD_DIR));
  const result = await writeFileAtomic(path, content, 0o755, backups);
  logWrite(p.log.message, result, path);
}

function isManagedBy(content: string, marker: string): boolean {
  const shebangEnd = content.indexOf('\n');
  return content.startsWith('#!') && content.startsWith(marker, shebangEnd);
}

function prepareSharedProject(planned: PlannedItem[]): string | undefined {
  const first = planned.find(({ target }) => target.projectDocument?.shared);
  if (!first?.target.projectDocument) return undefined;
  const { document, importPath } = sharedProjectLayout(first.target.projectDocument.path);
  for (const { target } of planned) {
    if (target.projectDocument?.shared) target.projectDocument.path = document;
  }
  return importPath;
}

function preflightWrites(
  planned: readonly PlannedItem[],
  projectDir: string,
  platform: NodeJS.Platform,
): void {
  // Mixed installs may also include machine-wide wt commands. Check only the project's own targets.
  const paths = planned
    .filter((entry) => entry.target.scope === 'project')
    .flatMap((entry) =>
      planItem(entry.item, entry.target, platform).flatMap((change) => {
        if ('path' in change) return [change.path];
        if (entry.item.kind === 'skill' && change.type === 'run') return [];
        if (entry.item.kind === 'plugin' && change.type === 'run') {
          if (entry.target.agent !== 'omp') return [join(entry.target.dir, 'settings.json')];
          return ['installed_plugins.json', 'omp-plugins.lock.json', 'node_modules'].map((path) =>
            join(entry.target.dir, 'plugins', path),
          );
        }
        throw new Error(`Not a project-local write: ${describeChange(change)}`);
      }),
    );
  if (paths.length) assertProjectWrites(projectDir, paths);
}

async function attachEmbedding(
  planned: PlannedItem[],
  options: RunOptions,
  machine: Machine,
): Promise<void> {
  for (const entry of planned) {
    if (
      entry.item.id === 'zvec-grep' &&
      entry.item.kind === 'installer' &&
      entry.target.scope === 'global'
    ) {
      const embedding = await chooseEmbedding(options, machine);
      entry.item = {
        ...entry.item,
        postInstall: [...(entry.item.postInstall ?? []), setModelCommand(embedding)],
      };
    }
  }
}

function planSummary(
  planned: readonly PlannedItem[],
  agents: readonly Agent[],
  projectDir: string,
  platform: NodeJS.Platform,
  importPath?: string,
): string {
  const shorten = shortener(projectDir);
  let showImport = importPath !== undefined;
  return planned
    .map((entry) => {
      const { item, target, forced } = entry;
      const recipients = target.name
        ? []
        : agents.filter(
            (a) =>
              consumersOf(item, target.scope).includes(a) &&
              (target.scope === 'project' || a === target.agent),
          );
      const scope = [
        targetLabel(target),
        forced && t('jedyny dostępny zakres', 'the only scope it supports'),
        recipients.join(', '),
      ]
        .filter(Boolean)
        .join(', ');
      const changes = plannedChanges(entry, platform);
      if (showImport && importPath && target.projectDocument?.shared) {
        const change: Change = {
          type: 'compose-claude-md',
          path: importPath,
          sections: [PROJECT_IMPORT_SECTION.body],
        };
        changes.splice(entry.commandCopies?.length ?? 0, 0, change);
        showImport = false;
      }
      const lines = changes.map(
        (change) => `    ${describeChange(change, shorten, t('pl', 'en'))}`,
      );
      return [`${itemLabel(item)} (${scope})`, ...lines].join('\n');
    })
    .join('\n');
}

function agentSkips(planned: readonly PlannedItem[], agents: readonly Agent[]) {
  const notes: string[] = [];
  for (const agent of agents) {
    const skipped = [
      ...new Set(
        planned
          .filter(({ item, target }) => !consumersOf(item, target.scope).includes(agent))
          .map(({ item }) => item.id),
      ),
    ];
    if (skipped.length)
      notes.push(
        t(
          `Pominięto dla ${agent} — ${skipped.join(', ')}`,
          `Not set up for ${agent}: ${skipped.join(', ')}`,
        ),
      );
  }
  return notes;
}

export async function run(options: RunOptions): Promise<PlannedItem[]> {
  if (!options.interactive) return configure(options);
  return p.withSession((signal) => configure({ ...options, signal }));
}

async function configure(options: RunOptions): Promise<PlannedItem[]> {
  p.intro('setup-ai');
  const draft = createAnswerDraft();
  let previous: Selection | undefined;

  const env = options.env ?? process.env;
  const machine = options.machine ?? detectMachine();
  const platform = machine.platform;
  while (true) {
    draft.writes.clear();
    const placement = await choosePlacement(options, env, machine, previous);
    const skips: string[] = [];
    for (const { id, requires } of placement.skippedDependencies()) {
      skips.push(
        t(`Pominięto ${id}. Wymaga ${requires.id}.`, `Skipped ${id}. Requires ${requires.id}.`),
      );
    }
    let planned = placement.resolve();
    for (const item of placement.skippedPlatform()) {
      skips.push(
        t(
          `Pominięto na ${platform} — ${itemLabel(item)}`,
          `Skipped on ${platform}: ${itemLabel(item)} (${item.platforms?.join(', ')} only)`,
        ),
      );
    }
    if (planned.length === 0) {
      for (const skip of skips) p.log.info(skip);
      if (options.interactive)
        await p.details(
          skips.join('\n'),
          t('Brak elementów do skonfigurowania.', 'Nothing to set up.'),
        );
      p.outro(t('Brak elementów do skonfigurowania.', 'Nothing to set up.'));
      return planned;
    }
    // Here ./.claude is ~/.claude, and project hooks there point at $CLAUDE_PROJECT_DIR, which breaks in every other project.
    const projectCategories = [
      ...new Set(
        planned.filter(({ target }) => target.scope === 'project').map(({ item }) => item.category),
      ),
    ];
    if (projectCategories.length > 0 && isHomeDir(options.projectDir, env)) {
      const globalAdvice =
        options.scope === 'project' || options.projectItems
          ? ''
          : `, or install them globally: --global ${projectCategories.join(',')}`;
      p.cancel(
        t(
          'Nie można instalować ustawień projektu w katalogu domowym. Uruchom setup-ai z katalogu projektu.',
          `Project items cannot go to your home directory. Run setup-ai from a project${globalAdvice}`,
        ),
      );
      process.exitCode = 1;
      return [];
    }
    let importPath: string | undefined;
    try {
      importPath = prepareSharedProject(planned);
    } catch (error) {
      if (planned.some(({ target }) => target.strictProject)) throw error;
      skips.push(
        t('Pominięto wspólne instrukcje projektu — ', 'Skipping shared project instructions: ') +
          messageOf(error),
      );
      p.log.info(skips.at(-1) ?? '');
      planned = planned.filter(({ target }) => !target.projectDocument?.shared);
      if (!planned.length) {
        p.outro(t('Brak dalszych elementów.', 'Nothing else to set up.'));
        return planned;
      }
    }
    if (!options.dryRun || existsSync(options.projectDir))
      preflightWrites(planned, options.projectDir, platform);
    if (options.interactive) p.stage(() => t('Wymagania', 'Requirements'), 'requirements');
    const gaps = await sharedProfileBlockers(planned, env);
    const credentials = await credentialChoices(planned, {
      interactive: options.interactive,
      dryRun: options.dryRun,
      env,
      coverage: (entry) =>
        [affectedBySkip(planned, entry), ...new Set(gaps.values())].filter(Boolean).join('\n'),
    });
    if (credentials.action === 'back') {
      previous = placement.selection;
      continue;
    }
    if (credentials.action === 'cancel') {
      p.cancel(t('Nic nie zainstalowano.', 'Nothing was installed.'));
      return [];
    }
    const excluded = credentialExclusions(planned, credentials.skipped, credentials.deferred);
    if (options.interactive) for (const entry of gaps.keys()) excluded.add(entry);
    for (const entry of excluded)
      skips.push(
        `${t('Pominięto ', 'Skipped ') + itemLabel(entry.item)} · ${targetLabel(entry.target)}`,
      );
    planned = planned.filter((entry) => !excluded.has(entry));
    const notices = [
      ...credentials.notes,
      ...new Set(gaps.values()),
      ...(await requirements(planned, env, credentials.references)),
    ];
    if (!planned.length) {
      const title = t('Pominięto wszystko', 'All items skipped');
      const reasons = [...skips, ...notices].join('\n');
      await presentText(options.interactive, reasons, title);
      p.outro(t('Nic nie zainstalowano.', 'Nothing was installed.'));
      return [];
    }
    if (usesLegacyTestWriting(options))
      notices.push(
        t(
          'Stary wpis test-writing wybiera teraz Testy razem z pluginem w tym samym zakresie.',
          'Legacy test-writing now selects Tests together with the plugin in the same scope.',
        ),
      );
    const ruleFilterDropsTests =
      options.only?.includes('engineering-plugins') &&
      options.rules &&
      !options.rules.includes('tests') &&
      !planned.some(({ item }) => item.id === 'tests');
    if (ruleFilterDropsTests) {
      notices.push(
        t(
          'Filtr reguł pomija Testy. Razem z nimi pominięto plugin test-writing. Dodaj tests do listy reguł, aby zainstalować oba elementy.',
          'The rule filter excludes Tests and its test-writing plugin. Add tests to the rule list to install both.',
        ),
      );
    }
    if (notices.length) {
      await presentText(options.interactive, notices.join('\n'), t('Wymagania', 'Requirements'));
    }
    if (options.interactive) p.stage(() => t('Konfiguracja', 'Configuration'), 'configuration');
    notices.push(
      ...(await configureCollegium(planned, env, options.interactive && !options.dryRun, options)),
    );
    const files = options.answersDir && answerFiles(options.answersDir);
    const personalSelected = planned.some(({ item }) => item.id === PERSONAL_SECTION);
    if (files) {
      planned = await withAnswers(planned, options, files, placement.configs, env, platform, draft);
      planned = await withModelSettings(planned, options, files.models, draft);
      if (options.interactive && !options.dryRun)
        planned = await withPersonalSection(planned, options, files.personal, draft);
    }
    planned = await withProjectAnswers(planned, draft, options.interactive && !options.dryRun);
    if (!options.dryRun || existsSync(options.projectDir))
      preflightWrites(planned, options.projectDir, platform);
    if (personalSelected && !planned.some(({ item }) => item.id === PERSONAL_SECTION))
      skips.push(
        t(
          'Pominięto sekcję osobistą zgodnie z wyborem w konfiguracji.',
          'Personal section skipped during configuration.',
        ),
      );
    for (const scope of ['global', 'project'] as const) {
      for (const [agent, answer] of Object.entries(draft[scope].evals)) {
        if (
          answer === null &&
          placement.agents.includes(agent as Agent) &&
          placement.selection[scope === 'global' ? 'globalItems' : 'projectItems']?.includes(
            'evals',
          )
        )
          skips.push(
            t(
              `Pominięto Evals dla ${agent} (${scopeLabel(scope)}) zgodnie z wyborem.`,
              `Skipped Evals for ${agent} (${scope}) by choice.`,
            ),
          );
      }
    }
    await attachEmbedding(planned, options, machine);
    if (options.interactive) p.stage(() => t('Przegląd zmian', 'Review changes'), 'review');
    const compatibility = agentSkips(planned, placement.agents);
    for (const skip of [...skips, ...compatibility]) p.log.info(skip);
    const summary = () =>
      previewChanges(
        planned,
        placement.agents,
        options.projectDir,
        platform,
        draft,
        files ? files.personal : undefined,
        [...skips, ...compatibility, ...notices],
        importPath,
      );
    if (options.dryRun) {
      await presentText(options.interactive, summary(), 'Plan');
      p.outro(t('Symulacja zakończona. Nic nie zapisano.', 'Dry run: nothing was written.'));
      return planned;
    }
    if (!options.interactive) p.note(summary(), 'Plan');
    if (options.interactive) {
      const choice = await p.select({
        context: summary,
        message: () => t('Przejrzyj plan przed zapisem', 'Review the plan before writing'),
        options: [
          { value: 'install', label: () => t('Zainstaluj', 'Install') },
          { value: 'back', label: () => t('Wstecz do katalogu', 'Back to catalog') },
          { value: 'cancel', label: () => t('Anuluj', 'Cancel') },
        ],
        initialValue: 'install',
        escapeValue: 'back',
      });
      if (choice === 'back') {
        previous = placement.selection;
        continue;
      }
      if (choice !== 'install') {
        p.cancel(t('Nic nie zainstalowano.', 'Nothing was installed.'));
        return planned;
      }
    }
    const backups = new Set<string>();
    options.signal?.throwIfAborted();
    await installPlan(
      planned,
      options,
      platform,
      backups,
      {
        skips,
        compatibility,
        issues: [],
        actions: [...credentials.reminders, ...credentials.notes],
      },
      draft,
      credentials.references,
      importPath,
    );
    return planned;
  }
}

function affectedBySkip(planned: readonly PlannedItem[], entry: PlannedItem) {
  const affected = [...credentialExclusions(planned, new Set([entry]), new Set())]
    .filter((p) => p !== entry)
    .map((p) => itemLabel(p.item));
  return affected.length
    ? t('Pominięcie serwera pominie też ', 'Skipping this server also skips ') + affected.join(', ')
    : '';
}

function previewChanges(
  planned: readonly PlannedItem[],
  agents: readonly Agent[],
  projectDir: string,
  platform: NodeJS.Platform,
  draft: AnswerDraft,
  personalPath: string | undefined,
  notes: readonly string[],
  importPath?: string,
) {
  const preview = [
    ...(draft.personal && personalPath && draft.writes.has(personalPath) ? [draft.personal] : []),
    planSummary(planned, agents, projectDir, platform, importPath),
    ...[...draft.writes.keys()].map((path) => t('Zapisz odpowiedzi · ', 'Save answers · ') + path),
  ];
  const projectPlugins = planned.filter(
    ({ item, target }) => item.kind === 'plugin' && target.scope === 'project',
  );
  if (projectPlugins.length) {
    preview.push(
      t(
        'Pluginy projektu używają marketplace i pamięci podręcznej użytkownika. Po instalacji otwórz nową sesję.',
        'Project plugins use the agent’s marketplace and user cache. Open a new session after setup.',
      ) +
        (projectPlugins.some(({ target }) => target.agent === 'claude')
          ? t(
              ' W otwartej sesji Claude Code uruchom /reload-plugins.',
              ' In an open Claude Code session, run /reload-plugins.',
            )
          : ''),
    );
  }
  return [...preview, ...notes].join('\n');
}

async function presentText(interactive: boolean, content: string, title: string) {
  if (interactive) await p.details(content, title);
  else p.note(content, title);
}

const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

async function installPlan(
  planned: PlannedItem[],
  options: RunOptions,
  platform: NodeJS.Platform,
  backups: Set<string>,
  reportNotes: ReportNotes,
  draft: AnswerDraft,
  references: ReadonlyMap<PlannedItem, ReadonlyMap<string, string>>,
  importPath?: string,
) {
  const abort = new AbortController();
  const onStopSignal = () => abort.abort();
  const signal = options.signal ? AbortSignal.any([options.signal, abort.signal]) : abort.signal;
  const results: Results = new Map();
  const title = ({ item, target }: PlannedItem) => `${itemLabel(item)} (${targetLabel(target)})`;
  const commandsDone = new Set<Item>();
  const commands = planned.filter((entry) => entry.commandCopies);
  for (;;) {
    if (options.interactive) p.stage(() => t('Instalacja', 'Installation'), 'installation');
    preflightWrites(planned, options.projectDir, platform);
    if (importPath) assertProjectWrites(options.projectDir, [importPath]);
    let last: Item | undefined;
    for (const name of STOP_SIGNALS) process.once(name, onStopSignal);
    const answerFailures: string[] = [];
    try {
      for (const [path, error] of await commitAnswerDraft(draft, backups, signal)) {
        const message =
          t(`Zapis odpowiedzi w ${path}`, `Save answers to ${path}`) +
          ' — ' +
          cleanDiagnostic(messageOf(error));
        answerFailures.push(message);
        p.log.error(message);
      }
      await execute(planned, results, {
        blockers: await installationBlockers(planned, options.env ?? process.env, results),
        signal,
        log: (line) => p.log.message(line),
        start(entry) {
          if (options.interactive) installProgress({ planned, results, current: entry, title });
          const { item, target } = entry;
          if (last !== item)
            p.log.step(
              planned.filter((p) => p.item === item).length > 1
                ? `${itemLabel(item)} (${scopeLabel(target.scope)})`
                : title(entry),
            );
          last = item;
        },
        failed: (entry, reason) => p.log.error(`${title(entry)}: ${reason}`),
        async run(entry, successfulPlugins, log) {
          const { item, target } = entry;
          const copies = commands.find((c) => c.item === item)?.commandCopies;
          if (copies && !commandsDone.has(item)) {
            await installBundledCommands(copies, backups);
            commandsDone.add(item);
          }
          if (importPath && target.projectDocument?.shared) {
            await updateClaudeMd(importPath, [PROJECT_IMPORT_SECTION], backups);
            importPath = undefined;
          }
          await installItem(
            item,
            target,
            {
              log,
              interactive: options.interactive,
              withTerminal: withPlainTerminal,
              signal,
              backups,
              successfulPlugins,
              oppReferences: references.get(entry),
            },
            platform,
          );
        },
      });
    } finally {
      for (const name of STOP_SIGNALS) process.off(name, onStopSignal);
    }
    if (signal.aborted) {
      const retained = [...backups].filter((path) => existsSync(path));
      p.cancel(
        t(
          'Przerwano. Zapisane pliki są kompletne. Pozostałe pominięto.',
          'Interrupted; files already written are complete, the rest was skipped.',
        ) +
          '\n' +
          report(results, title, retained, reportNotes, true),
      );
      if (options.interactive) {
        process.exitCode = 130;
        return;
      }
      process.exit(130);
    }
    const { failed, retained, notes, errors } = await summarizeAttempt(
      results,
      title,
      backups,
      answerFailures,
      reportNotes,
    );
    const retry = await showReport({
      results,
      title,
      retained,
      notes,
      errors,
      interactive: options.interactive,
      signal,
    });
    if (retry && !signal.aborted) {
      const pending = [...results]
        .filter(([, result]) => !isComplete(result))
        .map(([entry]) => entry);
      const env = options.env ?? process.env;
      p.stage(() => t('Wymagania', 'Requirements'), 'requirements');
      const decision = await credentialChoices(pending, {
        interactive: true,
        dryRun: false,
        env,
        retry: true,
        coverage: (entry) => affectedBySkip(planned, entry),
      });
      if (decision.action === 'continue') {
        references = decision.references;
        const excluded = credentialExclusions(planned, decision.skipped, decision.deferred);
        planned = planned.filter((entry) => !excluded.has(entry));
        reportNotes = {
          ...reportNotes,
          skips: [...reportNotes.skips, ...[...excluded].map(title)],
          actions: [...new Set([...reportNotes.actions, ...decision.reminders, ...decision.notes])],
        };
        const notes = await requirements(
          pending.filter((entry) => !excluded.has(entry)),
          env,
          references,
        );
        for (const entry of pending) results.delete(entry);
        if (notes.length) await p.details(notes.join('\n'), t('Wymagania', 'Requirements'));
        continue;
      }
    }
    if (errors) {
      process.exitCode = 1;
      p.cancel(
        failed.length
          ? t(
              `Błędy instalacji — ${failed.join(', ')}`,
              `Done with errors in: ${failed.join(', ')}`,
            )
          : t(
              'Zainstalowano, ale nie udało się usunąć części kopii zapasowych.',
              'Installed, but could not remove some backups.',
            ),
      );
    } else p.outro(t('Gotowe.', 'Done.'));
    return;
  }
}

type ResultTitle = (entry: PlannedItem) => string;
async function summarizeAttempt(
  results: Results,
  title: ResultTitle,
  backups: Set<string>,
  answerFailures: readonly string[],
  reportNotes: ReportNotes,
) {
  const failed = [...results].filter(([, r]) => !isComplete(r)).map(([entry]) => title(entry));
  failed.push(...answerFailures);
  const leftovers = failed.length ? [] : await removeInstallBackups(backups);
  for (const { path, error } of leftovers)
    p.log.error(
      `${t('Nie udało się usunąć kopii ', 'Could not remove backup ') + path}: ${cleanDiagnostic(messageOf(error))}`,
    );
  const retained = failed.length
    ? [...backups].filter((path) => existsSync(path))
    : leftovers.map((f) => f.path);
  const cleanupIssues = leftovers.map(
    ({ path, error }) =>
      t(`Nie udało się usunąć kopii ${path}`, `Could not remove backup ${path}`) +
      ' — ' +
      cleanDiagnostic(messageOf(error)),
  );
  const notes: ReportNotes = {
    ...reportNotes,
    issues: answerFailures,
    cleanupIssues,
    actions: [
      ...reportNotes.actions,
      ...collegiumActions(
        [...results].filter(([, result]) => isComplete(result)).map(([entry]) => entry),
      ),
    ],
  };
  const errors = failed.length > 0 || leftovers.length > 0;
  return { failed, retained, notes, errors };
}

interface ReportOptions {
  results: Results;
  title: ResultTitle;
  retained: readonly string[];
  notes: ReportNotes;
  errors: boolean;
  interactive: boolean;
  signal: AbortSignal;
}
async function showReport({
  results,
  title,
  retained,
  notes,
  errors,
  interactive,
  signal,
}: ReportOptions) {
  const heading = () =>
    errors ? t('Instalacja z błędami', 'Installation errors') : t('Podsumowanie', 'Summary');
  if (!interactive) {
    p.note(report(results, title, retained, notes, true), heading());
    return false;
  }

  p.stage(heading, 'summary');
  let retry = false;
  do {
    const action = await p.select({
      message: heading,
      context: () => report(results, title, retained, notes),
      initialValue: 'finish',
      options: [
        ...(errors ? [{ value: 'retry', label: () => t('Ponów nieudane', 'Retry failed') }] : []),
        { value: 'details', label: () => t('Pokaż szczegóły', 'Show details') },
        { value: 'finish', label: () => t('Zakończ', 'Finish') },
      ],
    });
    if (action === 'details')
      await p.details(() => report(results, title, retained, notes, true), heading);
    else {
      retry = action === 'retry';
      break;
    }
  } while (!signal.aborted);
  return retry;
}
