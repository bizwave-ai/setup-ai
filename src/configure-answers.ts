import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  type AnswerDraft,
  answered,
  type answerFiles,
  askLanguages,
  askModels,
  askOnePassword,
  type InterviewTopic,
} from './answers.ts';
import type { Agent, ClaudeMdSource, FilesItem, Item, Scope } from './catalog/types.ts';
import { savedSection, sectionId } from './claude-md.ts';
import { messageOf } from './errors.ts';
import {
  defaultEvalRules,
  type EvalDrafts,
  evalBody,
  evalHeading,
  evalSection,
  projectEvalAnswers,
} from './evals.ts';
import { readIfExists } from './fs.ts';
import {
  type ClaudeInterviewStatus,
  claudeInterviewer,
  claudeInterviewStatus,
  type InterviewUi,
  interview,
} from './interview.ts';
import { languageSection, parseLanguageAnswers } from './languages.ts';
import { type ModelAnswers, modelSettings, modelsInUse, parseModelAnswers } from './models.ts';
import {
  type OnePasswordAnswers,
  onePasswordSection,
  opFunctionsItem,
  parseOnePasswordAnswers,
} from './one-password.ts';
import type { ModelFlags, RunOptions } from './run.ts';
import { PERSONAL_SECTION, type PlannedItem } from './selection.ts';
import { mergeSettings } from './settings.ts';
import { type ConfigDir, globalTarget, PAYLOAD_DIR } from './target.ts';
import { askEvals, type EvalInterviewChoice } from './ui/evals.ts';
import { t } from './ui/locale.ts';
import * as p from './ui/prompts.ts';

const MODELS_ITEM = 'claude-models';

const interviewUi: InterviewUi = {
  ask: async (question, hint) => {
    p.note(question, t('Pytanie Claude', 'Claude question'));
    return answered(
      await p.text({
        message: () => t('Twoja odpowiedź', 'Your answer'),
        placeholder: hint,
        defaultValue: '',
      }),
    );
  },
  review: async (section) => {
    p.note(section, t('Podgląd instrukcji', 'Instructions preview'));
    const action = answered(
      await p.select<'accept' | 'revise' | 'skip'>({
        message: t('Użyć tej sekcji?', 'Use this section?'),
        options: [
          { value: 'accept', label: t('Użyj tej wersji', 'Use this version') },
          { value: 'revise', label: t('Wprowadź zmiany', 'Change something') },
          { value: 'skip', label: () => t('Pomiń sekcję', 'Skip the section') },
        ],
      }),
    );
    if (action !== 'revise') return { action };
    return {
      action,
      feedback: answered(await p.text({ message: t('Co zmienić?', 'What should change?') })),
    };
  },
  thinking: async (work) => {
    const spin = p.spinner({ message: t('Claude myśli', 'Claude is thinking') });
    try {
      return await work;
    } finally {
      spin.stop('');
    }
  },
};

const interviewStatusMessage = (state: ClaudeInterviewStatus) =>
  state === 'missing-cli'
    ? t('Brakuje polecenia claude w PATH.', 'The claude command is missing from PATH.')
    : state === 'login-required'
      ? t(
          'Zaloguj się do Claude w tej konfiguracji, aby użyć wywiadu.',
          'Sign in to Claude with this configuration to use the interview.',
        )
      : state === 'unknown'
        ? t(
            'Nie udało się potwierdzić logowania Claude. Możesz spróbować uruchomić wywiad.',
            'Claude login status is unknown. You can try the interview.',
          )
        : '';

type SectionKind = 'personal' | 'evals';

/** What the user wrote so far, kept when an interview fails and starts again. */
interface SectionNotes {
  draft: string;
  answers: string[];
}

async function claudeSection(
  options: RunOptions,
  env: NodeJS.ProcessEnv,
  kind: SectionKind,
  initial = '',
): Promise<EvalInterviewChoice> {
  const { signal } = options;
  const notes: SectionNotes = { draft: initial, answers: [] };
  let failed = false;

  for (;;) {
    signal?.throwIfAborted();
    const status = options.interviewer ? 'ready' : await claudeInterviewStatus(env, signal);
    const reason = interviewStatusMessage(status);
    if (reason) p.note(reason, t('Dostęp do Claude', 'Claude access'));

    const canInterview = status === 'ready' || status === 'unknown';
    const choice = await chooseSectionSource(kind, canInterview, failed);
    if (choice === 'retry') continue;
    if (choice === 'edit') {
      const answers = notes.answers.map((answer) => `- ${answer}`);
      return { action: 'edit', draft: [notes.draft, ...answers].filter(Boolean).join('\n') };
    }
    if (choice === 'skip' || choice === 'default') return { action: choice };

    const result = await runSectionInterview(options, env, kind, notes);
    if (result) return result;
    failed = true;
  }
}

async function chooseSectionSource(kind: SectionKind, canInterview: boolean, failed: boolean) {
  const personal = kind === 'personal';
  return answered(
    await p.select<'interview' | 'retry' | 'edit' | 'default' | 'skip'>({
      message: () =>
        personal
          ? t('Sekcja osobista', 'Personal instructions')
          : t('Zasady Evals dla Claude', 'Claude Evals rules'),
      options: [
        ...(canInterview
          ? [
              {
                value: 'interview' as const,
                label: () =>
                  failed
                    ? t('Ponów wywiad', 'Retry interview')
                    : t('Wywiad z Claude', 'Interview with Claude'),
                hint: () =>
                  t(
                    'Odpowiedzi zostaną wysłane do Claude. Pomijaj sekrety.',
                    'Answers are sent to Claude. Leave out secrets.',
                  ),
              },
            ]
          : [{ value: 'retry' as const, label: () => t('Sprawdź ponownie', 'Check again') }]),
        {
          value: 'edit',
          label: () => t('Wpisz instrukcje samodzielnie', 'Enter instructions manually'),
        },
        ...(personal
          ? []
          : [{ value: 'default' as const, label: () => t('Użyj domyślnych', 'Use defaults') }]),
        { value: 'skip', label: () => t('Pomiń sekcję', 'Skip this section') },
      ],
      initialValue: 'edit',
      escapeValue: 'skip',
    }),
  );
}

/** Returns undefined when the interview failed; the notes then hold what the user had answered. */
async function runSectionInterview(
  { interviewer, signal }: RunOptions,
  env: NodeJS.ProcessEnv,
  kind: SectionKind,
  notes: SectionNotes,
): Promise<EvalInterviewChoice | undefined> {
  const prompt = kind === 'personal' ? 'setup-ai/interview.md' : 'setup-ai/evals-interview.md';
  try {
    const claude = interviewer ?? claudeInterviewer(env, prompt, { signal });
    const answersSoFar = [notes.draft, ...notes.answers].filter(Boolean).join('\n');
    const section = await interview(
      (message, sessionId) =>
        claude(
          sessionId === undefined && answersSoFar
            ? `${message}\n\nThe user has already drafted these instructions or answers:\n${answersSoFar}`
            : message,
          sessionId,
        ),
      {
        ...interviewUi,
        async ask(question, hint) {
          const answer = await interviewUi.ask(question, hint);
          if (answer.trim()) notes.answers.push(answer.trim());
          return answer;
        },
        async review(text) {
          notes.draft = text;
          notes.answers = [];
          return interviewUi.review(text);
        },
      },
    );
    return section ? { action: 'accept', body: section.trim() } : { action: 'skip' };
  } catch (error) {
    signal?.throwIfAborted();
    p.log.warn(
      error instanceof Error && error.name === 'TimeoutError'
        ? t('Wywiad przekroczył limit czasu.', 'The interview timed out.')
        : t('Wywiad nie powiódł się.', 'The interview failed.'),
    );
    p.note(messageOf(error), t('Szczegóły wywiadu', 'Interview details'));
    return undefined;
  }
}

export async function withPersonalSection(
  planned: PlannedItem[],
  options: RunOptions,
  path: string,
  draft: AnswerDraft,
): Promise<PlannedItem[]> {
  const entries = planned.filter(({ item }) => item.id === PERSONAL_SECTION);
  if (!entries.length || !options.interactive || options.dryRun) return planned;
  const existing = existsSync(path);
  if (existing && !options.reinterview?.includes('personal')) return planned;

  while (draft.personal === undefined) {
    const initial = existing ? (await readFile(path, 'utf8')).trim() : '';
    const env = interviewEnv(options, entries);
    const choice = await claudeSection(options, env, 'personal', initial);
    let section: string | null = null;
    if (choice.action === 'accept') section = choice.body;
    if (choice.action === 'edit') {
      const body = await p.text({
        message: t(
          'Jak agent ma z Tobą pracować? Wpisz instrukcje bez danych poufnych.',
          'How should agents work with you? Enter instructions without confidential data.',
        ),
        multiline: true,
        initialValue: choice.draft,
      });
      if (body === null) continue;
      section = body.trim() || null;
    }
    draft.personal = section && (section.startsWith('## ') ? section : `## About me\n\n${section}`);
  }
  if (!draft.personal) return planned.filter(({ item }) => item.id !== PERSONAL_SECTION);
  draft.writes.set(path, `${draft.personal}\n`);
  return withSections(planned, [{ id: 'personal', text: draft.personal }], 'global');
}

function interviewEnv(options: RunOptions, candidates: readonly PlannedItem[]): NodeJS.ProcessEnv {
  const claude = candidates.find(({ target }) => target.agent === 'claude')?.target;
  return { ...(options.env ?? process.env), ...claude?.env };
}

function stageJson(draft: AnswerDraft, path: string, value: unknown): void {
  draft.writes.set(path, `${JSON.stringify(value, null, 2)}\n`);
}

type AnswerFiles = ReturnType<typeof answerFiles>;

/** The catalog fragment the plan installs for this CLAUDE.md section, if any. */
function plannedFragment(
  planned: readonly PlannedItem[],
  id: string,
  scope: Scope = 'global',
): string | undefined {
  for (const { item, target } of planned) {
    if (item.kind !== 'files' || target.scope !== scope) continue;
    const fragment = item.claudeMd?.find((source) => sectionId(source) === id);
    if (typeof fragment === 'string') return fragment;
  }
  return undefined;
}

function globalAnswerWanted(options: RunOptions, topic: InterviewTopic, path: string): boolean {
  return (
    options.interactive &&
    !options.dryRun &&
    (!existsSync(path) || Boolean(options.reinterview?.includes(topic)))
  );
}

async function withGlobalEvals(
  planned: PlannedItem[],
  options: RunOptions,
  path: string,
  draft: AnswerDraft,
): Promise<PlannedItem[]> {
  const relevant = planned.filter(
    ({ item, target }) =>
      target.scope === 'global' &&
      item.kind === 'files' &&
      item.claudeMd?.some((source) => sectionId(source) === 'evals'),
  );
  const agents = [...new Set(relevant.map(({ target }) => target.agent))];
  const pathFor = (agent: Agent) =>
    agent === 'claude' ? path : join(dirname(path), `evals-${agent}.md`);
  // Answers saved before each agent had its own file sit in the shared one.
  const savedPathFor = (agent: Agent) => (existsSync(pathFor(agent)) ? pathFor(agent) : path);
  const configurable = agents.filter((agent) =>
    globalAnswerWanted(options, 'evals', pathFor(agent)),
  );
  const cached = draft.global.evals;
  if (configurable.some((agent) => !(agent in cached))) {
    const initial: EvalDrafts = {};
    for (const agent of configurable) {
      initial[agent] =
        agent in cached
          ? cached[agent]
          : existsSync(savedPathFor(agent))
            ? evalBody(await readFile(savedPathFor(agent), 'utf8'))
            : '';
    }
    const result = await askEvals(configurable, 'global', {
      initial,
      interviewClaude: configurable.includes('claude')
        ? (body) => claudeSection(options, interviewEnv(options, relevant), 'evals', body)
        : undefined,
    });
    for (const agent of configurable) cached[agent] = agent in result ? result[agent] : '';
  }

  for (const agent of agents) {
    let text: string | undefined;
    if (configurable.includes(agent)) {
      if (cached[agent] !== null) {
        text = evalHeading(cached[agent] || (await defaultEvalRules(agent)));
        draft.writes.set(pathFor(agent), `${text}\n`);
      }
    } else if (existsSync(savedPathFor(agent))) {
      text = (await readFile(savedPathFor(agent), 'utf8')).trim();
    } else {
      continue;
    }
    planned = withSections(planned, [{ id: 'evals', text }], 'global', agent);
  }
  return planned;
}

/** Applies draft and existing answers to the selected global rules before showing the plan. */
export async function withAnswers(
  planned: PlannedItem[],
  options: RunOptions,
  files: AnswerFiles,
  configs: readonly ConfigDir[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  draft: AnswerDraft,
): Promise<PlannedItem[]> {
  const fragments = {
    evals: plannedFragment(planned, 'evals'),
    language: plannedFragment(planned, 'language'),
    onePassword: plannedFragment(planned, '1password'),
  };
  if (fragments.evals) planned = await withGlobalEvals(planned, options, files.evals, draft);

  const language = fragments.language && (await globalLanguageSection(options, files, draft));
  const onePassword =
    fragments.onePassword &&
    (await globalOnePasswordSection(options, files, draft, fragments.onePassword));
  const sections: SectionAnswer[] = [];
  if (language) sections.push(language);
  if (!onePassword) return withSections(planned, sections, 'global');

  sections.push(onePassword.section);
  const functions = opFunctionsEntry(planned, options, onePassword.answers, configs, env, platform);
  return [...withSections(planned, sections, 'global'), ...(functions ? [functions] : [])];
}

async function globalLanguageSection(
  options: RunOptions,
  { language: path }: AnswerFiles,
  draft: AnswerDraft,
): Promise<SectionAnswer | undefined> {
  if (globalAnswerWanted(options, 'language', path) && draft.global.language === undefined)
    draft.global.language = (await askLanguages()) ?? null;
  const { language } = draft.global;
  if (language) stageJson(draft, path, language);

  const answers =
    language ||
    (existsSync(path) ? parseLanguageAnswers(await readFile(path, 'utf8'), path) : undefined);
  return answers && { id: 'language', text: languageSection(answers) };
}

async function globalOnePasswordSection(
  options: RunOptions,
  files: AnswerFiles,
  draft: AnswerDraft,
  fragment: string,
) {
  const path = files['1password'];
  if (globalAnswerWanted(options, '1password', path) && draft.global.onePassword === undefined)
    draft.global.onePassword = (await askOnePassword()) ?? null;
  const { onePassword } = draft.global;
  if (onePassword) stageJson(draft, path, onePassword);

  const answers =
    onePassword ||
    (existsSync(path) ? parseOnePasswordAnswers(await readFile(path, 'utf8'), path) : undefined);
  if (!answers) return undefined;
  const base = await readFile(new URL(fragment, PAYLOAD_DIR), 'utf8');
  return { answers, section: { id: '1password', text: onePasswordSection(base, answers) } };
}

/** The shell functions for the service accounts, or a warning when this run cannot install them. */
function opFunctionsEntry(
  planned: readonly PlannedItem[],
  options: RunOptions,
  answers: OnePasswordAnswers,
  [config]: readonly ConfigDir[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): PlannedItem | undefined {
  const item = opFunctionsItem(answers, env, platform);
  const strictProject = planned.some(({ target }) => target.strictProject);
  if (item && config && !strictProject)
    return { item, target: globalTarget(config, options.projectDir), forced: false };

  if (answers.serviceAccounts.length > 0)
    p.log.warn(
      strictProject
        ? t('Tryb projektowy pomija zmiany w powłoce.', 'Project-only setup skips shell changes.')
        : t(
            'Automatyczna konfiguracja kont serwisowych wymaga zsh lub bash.',
            'Automatic service-account setup requires zsh or bash.',
          ),
    );
  return undefined;
}

export async function withProjectAnswers(
  planned: PlannedItem[],
  draft: AnswerDraft,
  interactive = true,
): Promise<PlannedItem[]> {
  const language = plannedFragment(planned, 'language', 'project');
  const op = plannedFragment(planned, '1password', 'project');
  const evals = plannedFragment(planned, 'evals', 'project');
  if (interactive && (language || op || evals))
    p.log.info(
      t(
        'Odpowiedzi trafią do wspólnych instrukcji projektu. Podawaj tylko ustawienia zespołu. Nie wpisuj tokenów ani sekretów.',
        'Project answers go into shared instructions. Use team settings only. Never enter tokens or other secrets.',
      ),
    );
  const doc = planned.find(({ target }) => target.scope === 'project' && target.projectDocument)
    ?.target.projectDocument?.path;
  const document = doc ? ((await readIfExists(doc))?.toString('utf8') ?? '') : '';
  const sections = [
    language && (await projectLanguageSection(document, draft, interactive)),
    op && (await projectOnePasswordSection(op, document, draft, interactive)),
    evals && (await projectEvalsSection(evals, planned, document, draft, interactive)),
  ].filter((section) => typeof section === 'object');
  const { onePassword } = draft.project;
  const configured = op && onePassword ? withOpCommands(planned, op, onePassword) : planned;
  return withSections(configured, sections, 'project');
}

function keptSection(document: string, id: string): SectionAnswer | undefined {
  const text = savedSection(document, id);
  return text ? { id, text } : undefined;
}

async function projectLanguageSection(
  document: string,
  draft: AnswerDraft,
  interactive: boolean,
): Promise<SectionAnswer | undefined> {
  if (interactive && draft.project.language === undefined)
    draft.project.language = (await askLanguages()) ?? null;
  const answers = draft.project.language;
  return answers
    ? { id: 'language', text: languageSection(answers) }
    : keptSection(document, 'language');
}

async function projectOnePasswordSection(
  fragment: string,
  document: string,
  draft: AnswerDraft,
  interactive: boolean,
): Promise<SectionAnswer | undefined> {
  if (interactive && draft.project.onePassword === undefined)
    draft.project.onePassword = (await askOnePassword(true)) ?? null;
  const answers = draft.project.onePassword;
  if (!answers) return keptSection(document, '1password');
  const base = await readFile(new URL(fragment, PAYLOAD_DIR), 'utf8');
  return { id: '1password', text: onePasswordSection(base, answers) };
}

function withOpCommands(
  planned: readonly PlannedItem[],
  fragment: string,
  { serviceAccounts }: OnePasswordAnswers,
): PlannedItem[] {
  const names = serviceAccounts.map(({ name }) => name);
  return planned.map((entry) =>
    entry.target.scope === 'project' &&
    entry.item.kind === 'files' &&
    entry.item.claudeMd?.includes(fragment)
      ? { ...entry, item: { ...entry.item, projectOpCommands: names } }
      : entry,
  );
}

async function projectEvalsSection(
  fragment: string,
  planned: readonly PlannedItem[],
  document: string,
  draft: AnswerDraft,
  interactive: boolean,
): Promise<SectionAnswer | undefined> {
  const target = planned.find(
    ({ item, target }) =>
      target.scope === 'project' && item.kind === 'files' && item.claudeMd?.includes(fragment),
  )?.target;
  const agents = target?.projectDocument?.agents ?? [];
  const cached = draft.project.evals;
  const previous = projectEvalAnswers(document);
  if (interactive && agents.some((agent) => !(agent in cached))) {
    const result = await askEvals(agents, 'project', { initial: { ...previous, ...cached } });
    for (const agent of agents) cached[agent] = agent in result ? result[agent] : '';
  }

  const kept = Object.keys(previous) as Agent[];
  if (!agents.length || !(interactive || kept.length)) return undefined;
  const audience = [...new Set([...kept, ...agents])];
  const answers = { ...previous };
  for (const agent of agents) if (agent in cached) answers[agent] = cached[agent];
  return { id: 'evals', text: await evalSection(audience, answers) };
}

interface SectionAnswer {
  id: string;
  /** Undefined removes the fragment from this plan; existing installed files remain additive. */
  text: string | undefined;
}

/** Never copy personal answers into shared project instructions. */
function withSections(
  planned: readonly PlannedItem[],
  sections: readonly SectionAnswer[],
  scope: Scope,
  agent?: Agent,
): PlannedItem[] {
  if (sections.length === 0) return [...planned];
  const replace = (source: ClaudeMdSource): ClaudeMdSource[] => {
    const section = sections.find(({ id }) => id === sectionId(source));
    if (!section) return [source];
    return section.text === undefined ? [] : [{ id: section.id, text: section.text }];
  };
  // Keep the same identity for copies of an item targeting multiple instances.
  const replaced = new Map<Item, FilesItem>();
  return planned.flatMap((entry) => {
    const { item } = entry;
    if (agent && entry.target.agent !== agent) return [entry];
    if (item.kind !== 'files' || !item.claudeMd || entry.target.scope !== scope) return [entry];
    let next = replaced.get(item);
    if (!next) {
      next = { ...item, claudeMd: item.claudeMd.flatMap(replace) };
      replaced.set(item, next);
    }
    const isEmptyItem =
      !next.claudeMd?.length &&
      !next.files.length &&
      !next.settings &&
      !next.hooks?.length &&
      !next.directories?.length &&
      !next.bundledCommands?.length &&
      !next.projectOpCommands?.length;
    if (isEmptyItem) return [];
    return [{ ...entry, item: next }];
  });
}

/** The planned model settings with the user's choices added, asked for when none are saved. */
export async function withModelSettings(
  planned: PlannedItem[],
  options: RunOptions,
  path: string,
  draft: AnswerDraft,
): Promise<PlannedItem[]> {
  const entry = planned.find(
    ({ item, target }) => item.id === MODELS_ITEM && target.scope === 'global',
  );
  if (entry?.item.kind !== 'files') {
    if (options.models) {
      p.log.warn(
        `--model, --subagent-model and --effort set the ${MODELS_ITEM} item, which is not planned. It installs globally only: add claude-settings to --only, or ${MODELS_ITEM} to --global-items.`,
      );
    }
    return planned;
  }
  const answers = await modelAnswers(options, path, draft);
  const settings = answers && modelSettings(answers);
  if (!settings || Object.keys(settings).length === 0) return planned;

  const { item } = entry;
  const next: FilesItem = {
    ...item,
    settings: mergeSettings({ ...item.settings }, { values: settings }),
  };
  return planned.map((planEntry) =>
    planEntry.item === item ? { ...planEntry, item: next } : planEntry,
  );
}

async function modelAnswers(
  options: RunOptions,
  path: string,
  draft: AnswerDraft,
): Promise<ModelAnswers | undefined> {
  const saved = existsSync(path)
    ? parseModelAnswers(await readFile(path, 'utf8'), path)
    : undefined;
  if (options.models) return withModelFlags(saved ?? {}, options.models);

  const ask =
    options.interactive &&
    !options.dryRun &&
    (!saved || Boolean(options.reinterview?.includes('models')));
  if (!ask) return saved;
  draft.models ??= await askModels();
  stageJson(draft, path, draft.models);
  return draft.models;
}

function withModelFlags(saved: ModelAnswers, flags: ModelFlags): ModelAnswers {
  const chosen: ModelAnswers = {
    ...saved,
    ...(flags.model ? { model: flags.model } : {}),
    ...(flags.subagentModel ? { subagentModel: flags.subagentModel } : {}),
  };
  const { effort } = flags;
  if (!effort) return chosen;
  const models = modelsInUse(chosen);
  if (models.length === 0) {
    p.log.warn(
      '--effort applies to the main and subagent models; choose one with --model or --subagent-model.',
    );
  }
  const flagged = Object.fromEntries(models.map((alias) => [alias, effort]));
  return { ...chosen, effort: { ...chosen.effort, ...flagged } };
}
