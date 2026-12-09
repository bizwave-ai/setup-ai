import { describe, expect, it } from 'vitest';
import { modelSettings, modelsInUse, parseModelAnswers } from './models.ts';

describe('modelSettings', () => {
  it('saves effort under each model’s canonical name, since user settings ignore a top-level level', () => {
    expect(modelSettings({ model: 'opus', effort: { opus: 'high', haiku: 'low' } })).toEqual({
      model: 'opus',
      modelSettings: {
        'claude-opus-5-5': { effortLevel: 'high' },
        'claude-haiku-5-5': { effortLevel: 'low' },
      },
    });
  });

  it('sets the subagent model as an environment variable', () => {
    expect(modelSettings({ subagentModel: 'haiku' })).toEqual({
      env: { CLAUDE_CODE_SUBAGENT_MODEL: 'haiku' },
    });
  });

  it('sets nothing for answers that keep every default', () => {
    expect(modelSettings({})).toEqual({});
  });
});

describe('modelsInUse', () => {
  it('counts both models of plan mode', () => {
    expect(modelsInUse({ model: 'opusplan' })).toEqual(['opus', 'sonnet']);
  });

  it('counts the subagent model once beside the main one', () => {
    expect(modelsInUse({ model: 'sonnet', subagentModel: 'sonnet' })).toEqual(['sonnet']);
  });

  it('is empty when the account default stays', () => {
    expect(modelsInUse({})).toEqual([]);
  });
});

describe('parseModelAnswers', () => {
  it('accepts plan mode as the main model', () => {
    expect(parseModelAnswers('{"model":"opusplan"}', 'models.json')).toEqual({ model: 'opusplan' });
  });

  it.each([
    { model: 'gpt' },
    { subagentModel: 'opusplan' },
    { effort: { opus: 'max' } },
    { effort: { gpt: 'low' } },
  ])('rejects %j', (answers) => {
    expect(() => parseModelAnswers(JSON.stringify(answers), 'models.json')).toThrow();
  });
});
