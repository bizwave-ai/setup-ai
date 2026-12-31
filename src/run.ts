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
import { type Change, describeChange, type Log } from './installers/types.ts';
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
  const env = options.env ?? process.env;
  const machine = options.machine ?? detectMachine();
  const platform = machine.platform;
  let previous: Selection | undefined;

  while (true) {
    draft.writes.clear();
    const placement = await choosePlacement(options, env, machine, previous);
    const skips = placementSkips(placement, platform);
    let planned = placement.resolve();
    if (planned.length === 0) {
      await reportNothingToSetUp(skips, options.interactive);
      return planned;
    }
    if (rejectHomeProject(planned, options, env)) return [];

    const shared = placeSharedInstructions(planned);
    planned = shared.planned;
    skips.push(...shared.skips);
    if (!planned.length) {
      p.outro(t('Brak dalszych elementów.', 'Nothing else to set up.'));
      return planned;
    }
    preflightConfiguredProject(planned, options, platform);

    const credentials = await resolveCredentials(planned, options, env);
    if (credentials.action === 'back') {
      previous = placement.selection;
      continue;
    }
    if (credentials.action === 'cancel') {
      p.cancel(t('Nic nie zainstalowano.', 'Nothing was installed.'));
      return [];
    }
    planned = credentials.planned;
    skips.push(...credentials.skips);
    const { notices } = credentials;
    if (!planned.length) {
      const reasons = [...skips, ...notices].join('\n');
      await presentText(options.interactive, reasons, t('Pominięto wszystko', 'All items skipped'));
      p.outro(t('Nic nie zainstalowano.', 'Nothing was installed.'));
      return [];
    }
    notices.push(...testRuleNotices(planned, options));
    if (notices.length)
      await presentText(options.interactive, notices.join('\n'), t('Wymagania', 'Requirements'));

    const configured = await collectAnswers(planned, placement, options, env, platform, draft);
    planned = configured.planned;
    notices.push(...configured.notices);
    skips.push(...configured.skips);
    await attachEmbedding(planned, options, machine);

    if (options.interactive) p.stage(() => t('Przegląd zmian', 'Review changes'), 'review');
    const compatibility = agentSkips(planned, placement.agents);
    for (const skip of [...skips, ...compatibility]) p.log.info(skip);
    const decision = await confirmPlan(options, () =>
      previewChanges(
        planned,
        placement.agents,
        options.projectDir,
        platform,
        draft,
        options.answersDir && answerFiles(options.answersDir).personal,
        [...skips, ...compatibility, ...notices],
        shared.importPath,
      ),
    );
    if (decision === 'back') {
      previous = placement.selection;
      continue;
    }
    if (decision === 'stop') return planned;

    options.signal?.throwIfAborted();
    await new InstallRun({
      planned,
      options,
      platform,
      draft,
      references: credentials.references,
      importPath: shared.importPath,
      reportNotes: {
        skips,
        compatibility,
        issues: [],
        actions: [...credentials.reminders, ...credentials.notes],
      },
    }).start();
    return planned;
  }
}

type Placement = Awaited<ReturnType<typeof choosePlacement>>;

function placementSkips(placement: Placement, platform: NodeJS.Platform): string[] {
  return [
    ...placement
      .skippedDependencies()
      .map(({ id, requires }) =>
        t(`Pominięto ${id}. Wymaga ${requires.id}.`, `Skipped ${id}. Requires ${requires.id}.`),
      ),
    ...placement
      .skippedPlatform()
      .map((item) =>
        t(
          `Pominięto na ${platform} — ${itemLabel(item)}`,
          `Skipped on ${platform}: ${itemLabel(item)} (${item.platforms?.join(', ')} only)`,
        ),
      ),
  ];
}

async function reportNothingToSetUp(skips: readonly string[], interactive: boolean) {
  const title = t('Brak elementów do skonfigurowania.', 'Nothing to set up.');
  for (const skip of skips) p.log.info(skip);
  if (interactive) await p.details(skips.join('\n'), title);
  p.outro(title);
}

/** In the home directory ./.claude is ~/.claude, and project hooks there point at $CLAUDE_PROJECT_DIR, which breaks in every other project. */
function rejectHomeProject(
  planned: readonly PlannedItem[],
  options: RunOptions,
  env: NodeJS.ProcessEnv,
): boolean {
  const projectCategories = [
    ...new Set(
      planned.filter(({ target }) => target.scope === 'project').map(({ item }) => item.category),
    ),
  ];
  if (projectCategories.length === 0 || !isHomeDir(options.projectDir, env)) return false;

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
  return true;
}

/** Without a usable shared document, the items that need it are left out and the rest goes on. */
function placeSharedInstructions(planned: PlannedItem[]): {
  planned: PlannedItem[];
  skips: string[];
  importPath?: string;
} {
  try {
    return { planned, skips: [], importPath: prepareSharedProject(planned) };
  } catch (error) {
    if (planned.some(({ target }) => target.strictProject)) throw error;
    const skip =
      t('Pominięto wspólne instrukcje projektu — ', 'Skipping shared project instructions: ') +
      messageOf(error);
    p.log.info(skip);
    return {
      planned: planned.filter(({ target }) => !target.projectDocument?.shared),
      skips: [skip],
    };
  }
}

function preflightConfiguredProject(
  planned: readonly PlannedItem[],
  { dryRun, projectDir }: RunOptions,
  platform: NodeJS.Platform,
) {
  if (!dryRun || existsSync(projectDir)) preflightWrites(planned, projectDir, platform);
}

async function resolveCredentials(
  planned: PlannedItem[],
  { interactive, dryRun }: RunOptions,
  env: NodeJS.ProcessEnv,
) {
  if (interactive) p.stage(() => t('Wymagania', 'Requirements'), 'requirements');
  const gaps = await sharedProfileBlockers(planned, env);
  const gapReasons = [...new Set(gaps.values())];
  const choices = await credentialChoices(planned, {
    interactive,
    dryRun,
    env,
    coverage: (entry) => [affectedBySkip(planned, entry), ...gapReasons].filter(Boolean).join('\n'),
  });
  if (choices.action !== 'continue') return { ...choices, planned, skips: [], notices: [] };

  const excluded = credentialExclusions(planned, choices.skipped, choices.deferred);
  if (interactive) for (const entry of gaps.keys()) excluded.add(entry);
  const kept = planned.filter((entry) => !excluded.has(entry));
  return {
    ...choices,
    planned: kept,
    skips: [...excluded].map(
      ({ item, target }) =>
        `${t('Pominięto ', 'Skipped ') + itemLabel(item)} · ${targetLabel(target)}`,
    ),
    notices: [
      ...choices.notes,
      ...gapReasons,
      ...(await requirements(kept, env, choices.references)),
    ],
  };
}

function testRuleNotices(planned: readonly PlannedItem[], options: RunOptions): string[] {
  const notices: string[] = [];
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
  if (ruleFilterDropsTests)
    notices.push(
      t(
        'Filtr reguł pomija Testy. Razem z nimi pominięto plugin test-writing. Dodaj tests do listy reguł, aby zainstalować oba elementy.',
        'The rule filter excludes Tests and its test-writing plugin. Add tests to the rule list to install both.',
      ),
    );
  return notices;
}

async function collectAnswers(
  selected: PlannedItem[],
  placement: Placement,
  options: RunOptions,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  draft: AnswerDraft,
) {
  const asks = options.interactive && !options.dryRun;
  if (options.interactive) p.stage(() => t('Konfiguracja', 'Configuration'), 'configuration');
  const notices = await configureCollegium(selected, env, asks, options);

  let planned = selected;
  if (options.answersDir) {
    const files = answerFiles(options.answersDir);
    planned = await withAnswers(planned, options, files, placement.configs, env, platform, draft);
    planned = await withModelSettings(planned, options, files.models, draft);
    if (asks) planned = await withPersonalSection(planned, options, files.personal, draft);
  }
  planned = await withProjectAnswers(planned, draft, asks);
  preflightConfiguredProject(planned, options, platform);

  const skips = evalSkips(placement, draft);
  const hasPersonal = (entries: readonly PlannedItem[]) =>
    entries.some(({ item }) => item.id === PERSONAL_SECTION);
  if (hasPersonal(selected) && !hasPersonal(planned))
    skips.unshift(
      t(
        'Pominięto sekcję osobistą zgodnie z wyborem w konfiguracji.',
        'Personal section skipped during configuration.',
      ),
    );
  return { planned, notices, skips };
}

function evalSkips({ agents, selection }: Placement, draft: AnswerDraft): string[] {
  return (['global', 'project'] as const).flatMap((scope) => {
    const items = selection[scope === 'global' ? 'globalItems' : 'projectItems'];
    if (!items?.includes('evals')) return [];
    return agents
      .filter((agent) => draft[scope].evals[agent] === null)
      .map((agent) =>
        t(
          `Pominięto Evals dla ${agent} (${scopeLabel(scope)}) zgodnie z wyborem.`,
          `Skipped Evals for ${agent} (${scope}) by choice.`,
        ),
      );
  });
}

async function confirmPlan(
  { interactive, dryRun }: RunOptions,
  summary: () => string,
): Promise<'install' | 'back' | 'stop'> {
  if (dryRun) {
    await presentText(interactive, summary(), 'Plan');
    p.outro(t('Symulacja zakończona. Nic nie zapisano.', 'Dry run: nothing was written.'));
    return 'stop';
  }
  if (!interactive) {
    p.note(summary(), 'Plan');
    return 'install';
  }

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
  if (choice === 'install' || choice === 'back') return choice;
  p.cancel(t('Nic nie zainstalowano.', 'Nothing was installed.'));
  return 'stop';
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

const entryTitle = ({ item, target }: PlannedItem) => `${itemLabel(item)} (${targetLabel(target)})`;

interface InstallPlan {
  planned: PlannedItem[];
  options: RunOptions;
  platform: NodeJS.Platform;
  draft: AnswerDraft;
  references: ReadonlyMap<PlannedItem, ReadonlyMap<string, string>>;
  reportNotes: ReportNotes;
  importPath?: string;
}

/** One confirmed plan, installed and retried until the user finishes. */
class InstallRun {
  private planned: PlannedItem[];
  private references: InstallPlan['references'];
  private reportNotes: ReportNotes;
  private importPath?: string;
  private lastStarted?: Item;
  private readonly options: RunOptions;
  private readonly platform: NodeJS.Platform;
  private readonly draft: AnswerDraft;
  private readonly commands: readonly PlannedItem[];
  private readonly commandsDone = new Set<Item>();
  private readonly results: Results = new Map();
  private readonly backups = new Set<string>();
  private readonly abort = new AbortController();
  private readonly signal: AbortSignal;

  constructor(plan: InstallPlan) {
    this.planned = plan.planned;
    this.references = plan.references;
    this.reportNotes = plan.reportNotes;
    this.importPath = plan.importPath;
    this.options = plan.options;
    this.platform = plan.platform;
    this.draft = plan.draft;
    this.commands = plan.planned.filter((entry) => entry.commandCopies);
    const outer = plan.options.signal;
    this.signal = outer ? AbortSignal.any([outer, this.abort.signal]) : this.abort.signal;
  }

  async start() {
    for (;;) {
      const answerFailures = await this.attemptInstall();
      if (this.signal.aborted) return this.stopInterrupted();

      const summary = await summarizeAttempt(
        this.results,
        this.backups,
        answerFailures,
        this.reportNotes,
      );
      const retry = await showReport({
        ...summary,
        results: this.results,
        interactive: this.options.interactive,
        signal: this.signal,
      });
      if (retry && !this.signal.aborted && (await this.prepareRetry())) continue;
      return finishRun(summary);
    }
  }

  private async attemptInstall(): Promise<string[]> {
    const { interactive, projectDir, env = process.env } = this.options;
    if (interactive) p.stage(() => t('Instalacja', 'Installation'), 'installation');
    preflightWrites(this.planned, projectDir, this.platform);
    if (this.importPath) assertProjectWrites(projectDir, [this.importPath]);

    this.lastStarted = undefined;
    const onStopSignal = () => this.abort.abort();
    for (const name of STOP_SIGNALS) process.once(name, onStopSignal);
    try {
      const answerFailures = await this.saveAnswers();
      await execute(this.planned, this.results, {
        blockers: await installationBlockers(this.planned, env, this.results),
        signal: this.signal,
        log: (line) => p.log.message(line),
        start: (entry) => this.announce(entry),
        failed: (entry, reason) => p.log.error(`${entryTitle(entry)}: ${reason}`),
        run: (entry, successfulPlugins, log) => this.installEntry(entry, successfulPlugins, log),
      });
      return answerFailures;
    } finally {
      for (const name of STOP_SIGNALS) process.off(name, onStopSignal);
    }
  }

  private async saveAnswers(): Promise<string[]> {
    const failures: string[] = [];
    for (const [path, error] of await commitAnswerDraft(this.draft, this.backups, this.signal)) {
      const message =
        t(`Zapis odpowiedzi w ${path}`, `Save answers to ${path}`) +
        ' — ' +
        cleanDiagnostic(messageOf(error));
      failures.push(message);
      p.log.error(message);
    }
    return failures;
  }

  private announce(entry: PlannedItem) {
    const { planned, results } = this;
    if (this.options.interactive)
      installProgress({ planned, results, current: entry, title: entryTitle });
    const { item, target } = entry;
    if (this.lastStarted !== item)
      p.log.step(
        planned.filter((other) => other.item === item).length > 1
          ? `${itemLabel(item)} (${scopeLabel(target.scope)})`
          : entryTitle(entry),
      );
    this.lastStarted = item;
  }

  private async installEntry(entry: PlannedItem, successfulPlugins: ReadonlySet<string>, log: Log) {
    const { item, target } = entry;
    const copies = this.commands.find((command) => command.item === item)?.commandCopies;
    if (copies && !this.commandsDone.has(item)) {
      await installBundledCommands(copies, this.backups);
      this.commandsDone.add(item);
    }
    if (this.importPath && target.projectDocument?.shared) {
      await updateClaudeMd(this.importPath, [PROJECT_IMPORT_SECTION], this.backups);
      this.importPath = undefined;
    }
    await installItem(
      item,
      target,
      {
        log,
        interactive: this.options.interactive,
        withTerminal: withPlainTerminal,
        signal: this.signal,
        backups: this.backups,
        successfulPlugins,
        oppReferences: this.references.get(entry),
      },
      this.platform,
    );
  }

  private stopInterrupted() {
    const retained = [...this.backups].filter((path) => existsSync(path));
    p.cancel(
      t(
        'Przerwano. Zapisane pliki są kompletne. Pozostałe pominięto.',
        'Interrupted; files already written are complete, the rest was skipped.',
      ) +
        '\n' +
        report(this.results, entryTitle, retained, this.reportNotes, true),
    );
    if (!this.options.interactive) process.exit(130);
    process.exitCode = 130;
  }

  /** Asks again for the missing credentials; false when the user gives up on the retry. */
  private async prepareRetry(): Promise<boolean> {
    const { env = process.env } = this.options;
    const pending = [...this.results]
      .filter(([, result]) => !isComplete(result))
      .map(([entry]) => entry);
    p.stage(() => t('Wymagania', 'Requirements'), 'requirements');
    const decision = await credentialChoices(pending, {
      interactive: true,
      dryRun: false,
      env,
      retry: true,
      coverage: (entry) => affectedBySkip(this.planned, entry),
    });
    if (decision.action !== 'continue') return false;

    this.references = decision.references;
    const excluded = credentialExclusions(this.planned, decision.skipped, decision.deferred);
    this.planned = this.planned.filter((entry) => !excluded.has(entry));
    const { skips, actions } = this.reportNotes;
    this.reportNotes = {
      ...this.reportNotes,
      skips: [...skips, ...[...excluded].map(entryTitle)],
      actions: [...new Set([...actions, ...decision.reminders, ...decision.notes])],
    };
    const notes = await requirements(
      pending.filter((entry) => !excluded.has(entry)),
      env,
      this.references,
    );
    for (const entry of pending) this.results.delete(entry);
    if (notes.length) await p.details(notes.join('\n'), t('Wymagania', 'Requirements'));
    return true;
  }
}

function finishRun({ failed, errors }: AttemptSummary) {
  if (!errors) {
    p.outro(t('Gotowe.', 'Done.'));
    return;
  }
  process.exitCode = 1;
  p.cancel(
    failed.length
      ? t(`Błędy instalacji — ${failed.join(', ')}`, `Done with errors in: ${failed.join(', ')}`)
      : t(
          'Zainstalowano, ale nie udało się usunąć części kopii zapasowych.',
          'Installed, but could not remove some backups.',
        ),
  );
}

interface AttemptSummary {
  failed: string[];
  retained: string[];
  notes: ReportNotes;
  errors: boolean;
}

async function summarizeAttempt(
  results: Results,
  backups: Set<string>,
  answerFailures: readonly string[],
  reportNotes: ReportNotes,
): Promise<AttemptSummary> {
  const failed = [...results].filter(([, r]) => !isComplete(r)).map(([entry]) => entryTitle(entry));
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

interface ReportOptions extends AttemptSummary {
  results: Results;
  interactive: boolean;
  signal: AbortSignal;
}
async function showReport({
  results,
  retained,
  notes,
  errors,
  interactive,
  signal,
}: ReportOptions) {
  const heading = () =>
    errors ? t('Instalacja z błędami', 'Installation errors') : t('Podsumowanie', 'Summary');
  if (!interactive) {
    p.note(report(results, entryTitle, retained, notes, true), heading());
    return false;
  }

  p.stage(heading, 'summary');
  let retry = false;
  do {
    const action = await p.select({
      message: heading,
      context: () => report(results, entryTitle, retained, notes),
      initialValue: 'finish',
      options: [
        ...(errors ? [{ value: 'retry', label: () => t('Ponów nieudane', 'Retry failed') }] : []),
        { value: 'details', label: () => t('Pokaż szczegóły', 'Show details') },
        { value: 'finish', label: () => t('Zakończ', 'Finish') },
      ],
    });
    if (action === 'details')
      await p.details(() => report(results, entryTitle, retained, notes, true), heading);
    else {
      retry = action === 'retry';
      break;
    }
  } while (!signal.aborted);
  return retry;
}
