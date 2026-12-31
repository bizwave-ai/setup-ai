import { dirname, join } from 'node:path';
import type { EvalDrafts } from './evals.ts';
import { writeFileAtomic } from './fs.ts';
import { LANGUAGE_USES, type LanguageAnswers, parseLanguages } from './languages.ts';
import {
  EFFORT_LEVELS,
  type EffortLevel,
  MAIN_MODELS,
  type MainModel,
  MODELS,
  type ModelAlias,
  type ModelAnswers,
  modelsInUse,
} from './models.ts';
import { commandNameProblem, type OnePasswordAnswers, tokenVariable } from './one-password.ts';
import { setupAiConfigDir } from './target.ts';
import { t } from './ui/locale.ts';
import * as p from './ui/prompts.ts';

export const INTERVIEW_TOPICS = ['personal', 'evals', 'language', '1password', 'models'] as const;
export type InterviewTopic = (typeof INTERVIEW_TOPICS)[number];

interface RuleAnswers {
  language?: LanguageAnswers | null;
  onePassword?: OnePasswordAnswers | null;
  evals: EvalDrafts;
}

export interface AnswerDraft {
  global: RuleAnswers;
  project: RuleAnswers;
  personal?: string | null;
  models?: ModelAnswers;
  /** Rebuilt from the current plan; the caches above survive returning to the catalog. */
  writes: Map<string, string>;
}

export function createAnswerDraft(): AnswerDraft {
  return { global: { evals: {} }, project: { evals: {} }, writes: new Map() };
}

export async function commitAnswerDraft(
  draft: AnswerDraft,
  backups: Set<string>,
  signal?: AbortSignal,
): Promise<Map<string, unknown>> {
  const failures = new Map<string, unknown>();
  for (const [path, content] of draft.writes) {
    if (signal?.aborted) break;
    try {
      const result = await writeFileAtomic(path, content, undefined, backups);
      if (result !== 'unchanged') {
        p.log.success(
          t(
            `Zapisano w ${path}. Przechowuj plik obok profilu, aby użyć go na innych komputerach.`,
            `Saved to ${path}. Keep it next to your profile to reuse it on other machines.`,
          ),
        );
      }
      draft.writes.delete(path);
    } catch (error) {
      failures.set(path, error);
    }
  }
  return failures;
}

/** Where answers are kept, so later runs and other machines reuse them without asking. */
export function answersDir(
  configPath: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return configPath ? dirname(configPath) : setupAiConfigDir(env);
}

export function answerFiles(dir: string): Record<InterviewTopic, string> {
  return {
    personal: join(dir, 'personal.md'),
    evals: join(dir, 'evals.md'),
    language: join(dir, 'languages.json'),
    '1password': join(dir, '1password.json'),
    models: join(dir, 'models.json'),
  };
}

export function answered<T>(value: T | null): T {
  if (value === null) p.cancelSession(t('Anulowano.', 'Cancelled.'));
  return value;
}

export async function askLanguages(): Promise<LanguageAnswers | undefined> {
  const wanted = answered(
    await p.confirm({
      message: () =>
        t(
          'Dostosować języki rozmowy, kodu i dokumentacji?',
          'Pick a language for each kind of text the agent writes (conversation, commits, PRs, code, docs)?',
        ),
    }),
  );
  if (!wanted) return undefined;
  const input = answered(
    await p.text({
      message: () =>
        t(
          'Jakich języków używasz? Oddziel je przecinkami.',
          'Which languages do you work in? Separate them with commas.',
        ),
      placeholder: () => t('polski, English', 'Polish, English'),
      validate: (value) => {
        const { codes, unknown } = parseLanguages(value ?? '');
        if (unknown.length > 0) {
          return t(
            `Nieznany język lub kod ISO — ${unknown.join(', ')}. Spróbuj „polski” lub „pl”.`,
            `Not a language name or ISO code: ${unknown.join(', ')}. Try "Polish", "polski" or "pl".`,
          );
        }
        return codes.length === 0
          ? t('Podaj przynajmniej jeden język.', 'Name at least one language.')
          : undefined;
      },
    }),
  );
  const { codes: languages } = parseLanguages(input);
  if (languages.length > 1) return answered(await p.assignLanguages(languages));
  return {
    languages,
    uses: Object.fromEntries(
      LANGUAGE_USES.map(({ key }) => [key, languages[0]]),
    ) as LanguageAnswers['uses'],
  };
}

const KEEP_DEFAULT = 'default';
const labelOf = (alias: string) => MODELS.find((model) => model.alias === alias)?.label ?? alias;

export async function askModels(): Promise<ModelAnswers> {
  const model = answered(
    await p.select<MainModel | typeof KEEP_DEFAULT>({
      message: () => t('Model główny', 'Main model:'),
      options: [
        { value: KEEP_DEFAULT, label: () => t('Domyślny dla konta', "Your account's default") },
        ...MAIN_MODELS.map((alias) => ({
          value: alias,
          label:
            alias === 'opusplan'
              ? t('Opus do planowania, Sonnet do reszty', 'Opus in plan mode, Sonnet for the rest')
              : labelOf(alias),
        })),
      ],
    }),
  );
  const subagentModel = answered(
    await p.select<ModelAlias | typeof KEEP_DEFAULT>({
      message: () => t('Model dla subagentów', 'Model for subagents:'),
      options: [
        {
          value: KEEP_DEFAULT,
          label: () => t('Decyduje Claude lub agent', 'Chosen by Claude or the agent'),
        },
        ...MODELS.map(({ alias, label }) => ({ value: alias, label })),
      ],
    }),
  );
  const chosen: ModelAnswers = {
    ...(model === KEEP_DEFAULT ? {} : { model }),
    ...(subagentModel === KEEP_DEFAULT ? {} : { subagentModel }),
  };
  const effort: ModelAnswers['effort'] = {};
  for (const alias of modelsInUse(chosen)) {
    const level = answered(
      await p.select<EffortLevel | typeof KEEP_DEFAULT>({
        message: () =>
          t(`Domyślny wysiłek dla ${labelOf(alias)}`, `Default effort for ${labelOf(alias)}:`),
        options: [
          {
            value: KEEP_DEFAULT,
            label: () => t('Domyślny dla Claude Code', "Claude Code's default"),
          },
          ...EFFORT_LEVELS.map((value) => ({ value, label: value })),
        ],
      }),
    );
    if (level !== KEEP_DEFAULT) effort[alias] = level;
  }
  return Object.keys(effort).length > 0 ? { ...chosen, effort } : chosen;
}

export async function askOnePassword(project = false): Promise<OnePasswordAnswers | undefined> {
  if (project) {
    const serviceAccounts = await askServiceAccounts([], true);
    return serviceAccounts.length ? { accounts: [], serviceAccounts } : undefined;
  }
  const wanted = answered(
    await p.confirm({
      message: () =>
        t(
          'Dostosować konta i polecenia 1Password dla agentów?',
          'Tell the 1Password rule about your setup, such as several accounts or a service-account token for agents?',
        ),
    }),
  );
  if (!wanted) return undefined;
  const signIn = await askAccounts();
  // The service-account commands are shell functions for zsh and bash, which Windows lacks.
  const serviceAccounts =
    process.platform === 'win32' ? [] : await askServiceAccounts(signIn.accounts, false);
  if (serviceAccounts.length > 0) {
    const exports = serviceAccounts.map(({ name }) => `export ${tokenVariable(name)}=…`);
    p.note(
      [
        ...exports,
        '',
        t(
          'Ustaw tokeny w profilu powłoki, np. z pęku kluczy, przed uruchomieniem agenta.',
          'Set each token in your shell profile, for example from your keychain, before you',
        ),
        t(
          'setup-ai nie odczytuje ani nie zapisuje tokenów.',
          'start an agent. setup-ai never reads or stores the token.',
        ),
      ].join('\n'),
      t('Twoje tokeny', 'Your tokens'),
    );
  }
  return { ...signIn, serviceAccounts };
}

async function askAccounts(): Promise<Pick<OnePasswordAnswers, 'accounts' | 'choosing'>> {
  const several = answered(
    await p.confirm({
      message: () =>
        t('Korzystasz z kilku kont 1Password?', 'Do you use more than one 1Password account?'),
      initialValue: false,
    }),
  );
  if (!several) return { accounts: [] };
  const input = answered(
    await p.text({
      message: () =>
        t(
          'Adresy logowania oddzielone przecinkami',
          'Their sign-in addresses, separated by commas:',
        ),
      placeholder: 'my.1password.com, acme.1password.com',
      validate: (value) =>
        addresses(value ?? '').length < 2
          ? t('Podaj przynajmniej dwa adresy.', 'List at least two addresses.')
          : undefined,
    }),
  );
  const choosing = answered(
    await p.text({
      message: () =>
        t(
          'Jak agent ma wybierać konto? Pozostaw puste, jeśli nie masz preferencji.',
          'How should the agent choose between them? Leave empty for no preference.',
        ),
      placeholder: () =>
        t(
          'acme.1password.com w ~/acme, poza tym my.1password.com',
          'acme.1password.com under ~/acme, my.1password.com elsewhere',
        ),
      defaultValue: '',
    }),
  ).trim();
  return { accounts: addresses(input), ...(choosing ? { choosing } : {}) };
}

const addresses = (input: string) =>
  input
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

async function askServiceAccounts(
  accounts: readonly string[],
  project: boolean,
): Promise<OnePasswordAnswers['serviceAccounts']> {
  const found: OnePasswordAnswers['serviceAccounts'] = [];
  let more = answered(
    await p.confirm({
      message: () =>
        project
          ? t(
              'Dodać do projektu nazwy poleceń kont serwisowych? Powłoka pozostanie bez zmian.',
              'Add service-account command names to project instructions? Shell setup stays unchanged.',
            )
          : t(
              'Masz token konta serwisowego 1Password? setup-ai doda polecenie powłoki, które go użyje.',
              'Do you have a 1Password service-account token for agents? setup-ai adds a shell command that runs op with it.',
            ),
      initialValue: false,
    }),
  );
  while (more) {
    const taken = found.map(({ name }) => name);
    const name = answered(
      await p.text({
        message: () => t('Nazwa polecenia', 'Name of the command:'),
        placeholder: 'opp',
        validate: (value) => {
          const problem = commandNameProblem(value, taken);
          return problem
            ? t(
                value === 'op'
                  ? 'Wybierz własną nazwę, np. opp'
                  : taken.includes(value)
                    ? 'Ta nazwa jest już zajęta.'
                    : 'Zacznij od małej litery. Używaj małych liter, cyfr i _.',
                problem,
              )
            : undefined;
        },
      }),
    );
    const vault = project
      ? ''
      : answered(
          await p.text({
            message: () =>
              t(
                `Sejf dla polecenia ${name} (puste pomija)`,
                `Vault ${name} adds to item and document calls (leave empty for none):`,
              ),
            placeholder: 'Agentic',
            defaultValue: '',
          }),
        ).trim();
    const account =
      accounts.length > 0
        ? answered(
            await p.select<string>({
              message: () => t(`Konto dla tokena ${name}`, `Account the ${name} token belongs to:`),
              options: accounts.map((address) => ({ value: address, label: address })),
            }),
          )
        : undefined;
    found.push({ name, ...(vault ? { vault } : {}), ...(account ? { account } : {}) });
    more = answered(
      await p.confirm({
        message: () => t('Dodać kolejne?', 'Add another one?'),
        initialValue: false,
      }),
    );
  }
  return found;
}
