/** Claude Code saves effort per model under its canonical name, so each alias needs one. */
export const MODELS = [
  { alias: 'opus', id: 'claude-opus-5-5', label: 'Opus' },
  { alias: 'sonnet', id: 'claude-sonnet-5-5', label: 'Sonnet' },
  { alias: 'haiku', id: 'claude-haiku-5-5', label: 'Haiku' },
  { alias: 'fable', id: 'claude-fable-5-2', label: 'Fable' },
] as const;

export type ModelAlias = (typeof MODELS)[number]['alias'];

/** Uses `opus` in plan mode and `sonnet` for the rest. */
export const PLAN_MODE_ALIAS = 'opusplan';
export type MainModel = ModelAlias | typeof PLAN_MODE_ALIAS;

export const MAIN_MODELS: readonly MainModel[] = [
  ...MODELS.map(({ alias }) => alias),
  PLAN_MODE_ALIAS,
];

/** The levels `modelSettings` accepts; `max` can only be picked for one session. */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

/** Each field left out keeps Claude Code's own default. */
export interface ModelAnswers {
  model?: MainModel;
  subagentModel?: ModelAlias;
  effort?: Partial<Record<ModelAlias, EffortLevel>>;
}

export function parseModelAnswers(raw: string, path: string): ModelAnswers {
  const data = JSON.parse(raw) as ModelAnswers;
  const problem = modelAnswersProblem(data);
  if (problem) throw new Error(`${path}: ${problem}`);
  return data;
}

function modelAnswersProblem(answers: ModelAnswers): string | undefined {
  if (answers.model !== undefined && !MAIN_MODELS.includes(answers.model)) {
    return `unknown model ${answers.model}; choose ${MAIN_MODELS.join(', ')}`;
  }
  if (answers.subagentModel !== undefined && !isModelAlias(answers.subagentModel)) {
    return `unknown subagent model ${answers.subagentModel}; choose ${aliases().join(', ')}`;
  }
  for (const [alias, level] of Object.entries(answers.effort ?? {})) {
    if (!isModelAlias(alias)) return `unknown model ${alias} in effort`;
    if (!isEffortLevel(level)) {
      return `unknown effort ${level}; choose ${EFFORT_LEVELS.join(', ')}`;
    }
  }
  return undefined;
}

/** The models whose effort matters for these choices, in catalog order. */
export function modelsInUse(answers: Pick<ModelAnswers, 'model' | 'subagentModel'>): ModelAlias[] {
  const main = answers.model === PLAN_MODE_ALIAS ? ['opus', 'sonnet'] : [answers.model];
  const used: (string | undefined)[] = [...main, answers.subagentModel];
  return aliases().filter((alias) => used.includes(alias));
}

/** The `settings.json` keys these answers set. */
export function modelSettings(answers: ModelAnswers): Record<string, unknown> {
  const settings: Record<string, unknown> = {};
  if (answers.model) settings.model = answers.model;
  if (answers.subagentModel) settings.env = { CLAUDE_CODE_SUBAGENT_MODEL: answers.subagentModel };
  const efforts = MODELS.filter(({ alias }) => answers.effort?.[alias]).map(({ alias, id }) => [
    id,
    { effortLevel: answers.effort?.[alias] },
  ]);
  if (efforts.length > 0) settings.modelSettings = Object.fromEntries(efforts);
  return settings;
}

const aliases = (): ModelAlias[] => MODELS.map(({ alias }) => alias);

const isModelAlias = (value: string): value is ModelAlias =>
  (aliases() as string[]).includes(value);

const isEffortLevel = (value: string): value is EffortLevel =>
  (EFFORT_LEVELS as readonly string[]).includes(value);
