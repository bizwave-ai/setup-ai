import { dirname, join } from 'node:path';
import * as p from '@clack/prompts';
import {
  defaultLanguageFor,
  LANGUAGE_USES,
  type LanguageAnswers,
  type LanguageUse,
  languageName,
  parseLanguages,
} from './languages.ts';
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

export const INTERVIEW_TOPICS = ['personal', 'evals', 'language', '1password', 'models'] as const;
export type InterviewTopic = (typeof INTERVIEW_TOPICS)[number];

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

export function answered<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) {
    p.cancel('Cancelled.');
    process.exit(130);
  }
  return value as Exclude<T, symbol>;
}

export async function askLanguages(): Promise<LanguageAnswers | undefined> {
  const wanted = answered(
    await p.confirm({
      message:
        'Pick a language for each kind of text the agent writes (conversation, commits, PRs, code, docs)?',
    }),
  );
  if (!wanted) return undefined;
  const input = answered(
    await p.text({
      message: 'Which languages do you work in? Separate them with commas.',
      placeholder: 'Polish, English',
      validate: (value) => {
        const { codes, unknown } = parseLanguages(value ?? '');
        if (unknown.length > 0) {
          return `Not a language name or ISO code: ${unknown.join(', ')}. Try "Polish", "polski" or "pl".`;
        }
        return codes.length === 0 ? 'Name at least one language.' : undefined;
      },
    }),
  );
  const { codes: languages } = parseLanguages(input);
  const uses = {} as Record<LanguageUse, string>;
  for (const { key, label } of LANGUAGE_USES) {
    uses[key] =
      languages.length === 1
        ? (languages[0] as string)
        : answered(
            await p.select<string>({
              message: `${label}:`,
              options: languages.map((code) => ({ value: code, label: languageName(code) })),
              initialValue: defaultLanguageFor(key, languages),
            }),
          );
  }
  return { languages, uses };
}

const KEEP_DEFAULT = 'default';
const labelOf = (alias: string) => MODELS.find((model) => model.alias === alias)?.label ?? alias;

export async function askModels(): Promise<ModelAnswers> {
  const model = answered(
    await p.select<MainModel | typeof KEEP_DEFAULT>({
      message: 'Main model:',
      options: [
        { value: KEEP_DEFAULT, label: "Your account's default" },
        ...MAIN_MODELS.map((alias) => ({
          value: alias,
          label: alias === 'opusplan' ? 'Opus in plan mode, Sonnet for the rest' : labelOf(alias),
        })),
      ],
    }),
  );
  const subagentModel = answered(
    await p.select<ModelAlias | typeof KEEP_DEFAULT>({
      message: 'Model for subagents:',
      options: [
        { value: KEEP_DEFAULT, label: 'Chosen by Claude or the agent' },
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
        message: `Default effort for ${labelOf(alias)}:`,
        options: [
          { value: KEEP_DEFAULT, label: "Claude Code's default" },
          ...EFFORT_LEVELS.map((value) => ({ value, label: value })),
        ],
      }),
    );
    if (level !== KEEP_DEFAULT) effort[alias] = level;
  }
  return Object.keys(effort).length > 0 ? { ...chosen, effort } : chosen;
}

export async function askOnePassword(): Promise<OnePasswordAnswers | undefined> {
  const wanted = answered(
    await p.confirm({
      message:
        'Tell the 1Password rule about your setup, such as several accounts or a service-account token for agents?',
    }),
  );
  if (!wanted) return undefined;
  const signIn = await askAccounts();
  // The service-account commands are shell functions for zsh and bash, which Windows lacks.
  const serviceAccounts =
    process.platform === 'win32' ? [] : await askServiceAccounts(signIn.accounts);
  if (serviceAccounts.length > 0) {
    const exports = serviceAccounts.map(({ name }) => `export ${tokenVariable(name)}=…`);
    p.note(
      [
        ...exports,
        '',
        'Set each token in your shell profile, for example from your keychain, before you',
        'start an agent. setup-ai never reads or stores the token.',
      ].join('\n'),
      'Your tokens',
    );
  }
  return { ...signIn, serviceAccounts };
}

async function askAccounts(): Promise<Pick<OnePasswordAnswers, 'accounts' | 'choosing'>> {
  const several = answered(
    await p.confirm({
      message: 'Do you use more than one 1Password account?',
      initialValue: false,
    }),
  );
  if (!several) return { accounts: [] };
  const input = answered(
    await p.text({
      message: 'Their sign-in addresses, separated by commas:',
      placeholder: 'my.1password.com, acme.1password.com',
      validate: (value) =>
        addresses(value ?? '').length < 2 ? 'List at least two addresses.' : undefined,
    }),
  );
  const choosing = answered(
    await p.text({
      message: 'How should the agent choose between them? Leave empty for no preference.',
      placeholder: 'acme.1password.com under ~/acme, my.1password.com elsewhere',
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
): Promise<OnePasswordAnswers['serviceAccounts']> {
  const found: OnePasswordAnswers['serviceAccounts'] = [];
  let more = answered(
    await p.confirm({
      message:
        'Do you have a 1Password service-account token for agents? setup-ai adds a shell command that runs op with it.',
      initialValue: false,
    }),
  );
  while (more) {
    const taken = found.map(({ name }) => name);
    const name = answered(
      await p.text({
        message: 'Name of the command:',
        placeholder: 'opa',
        validate: (value) => commandNameProblem(value ?? '', taken),
      }),
    );
    const vault = answered(
      await p.text({
        message: `Vault ${name} adds to item and document calls (leave empty for none):`,
        placeholder: 'Agentic',
        defaultValue: '',
      }),
    ).trim();
    const account =
      accounts.length > 0
        ? answered(
            await p.select<string>({
              message: `Account the ${name} token belongs to:`,
              options: accounts.map((address) => ({ value: address, label: address })),
            }),
          )
        : undefined;
    found.push({ name, ...(vault ? { vault } : {}), ...(account ? { account } : {}) });
    more = answered(await p.confirm({ message: 'Add another one?', initialValue: false }));
  }
  return found;
}
