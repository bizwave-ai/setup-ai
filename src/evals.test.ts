import { describe, expect, it } from 'vitest';
import {
  evalBody,
  evalSection,
  newEvalRow,
  projectEvalAnswers,
  renderEvalRow,
  validEvalLimit,
} from './evals.ts';

describe('Evals rules', () => {
  it.each(['', '0', '100', '90%', '0.7', '0,7', ' 70 '])('accepts a limit of "%s"', (value) => {
    expect(validEvalLimit(value)).toBe(true);
  });

  it.each(['.70%', '101', '100.1%', '-1', '+1', 'Infinity', '0.90e2', 'ten'])(
    'asks the user to clarify "%s"',
    (value) => {
      expect(validEvalLimit(value)).toBe(false);
    },
  );

  it('renders percentages literally alongside free-form notes', () => {
    expect(
      renderEvalRow({
        account: 'Eval Lab',
        fiveHour: '90%',
        weekly: '0,7',
        notes: '- Report the next reset.',
      }),
    ).toBe(
      [
        '- Run evals with the approved account Eval Lab.',
        '- Stop at 90% of the five-hour usage limit.',
        '- Stop at 0.7% of the weekly usage limit.',
        '- Report the next reset.',
      ].join('\n'),
    );
  });

  it('preserves existing Markdown, omits skipped rows and uses harness defaults for empty rows', async () => {
    const earlier = '## Running evals\n\n- Max .70% weekly, as previously written.';
    const body = evalBody(earlier);
    expect(renderEvalRow(newEvalRow(body))).toBe(body);
    expect(
      await evalSection(['claude', 'codex', 'omp'], { claude: body, codex: null, omp: '' }),
    ).toContain(`### Claude Code only\n\n${body}`);
    const section = await evalSection(['codex', 'omp'], { codex: null });
    expect(section).not.toContain('Codex only');
    expect(section).toContain('### oh-my-pi only');
    await expect(evalSection(['claude'], { claude: null })).resolves.toBeUndefined();
  });
});

it('restores previous project Evals notes by harness from the managed section', async () => {
  const answers = {
    codex: 'Keep my notes.\n### Additional context\nTest.',
    omp: 'Custom account.',
  };
  const doc = `Other text\n<!-- setup-ai:evals -->\n${await evalSection(['codex', 'omp'], answers)}\n<!-- /setup-ai:evals -->\nOther text`;
  expect(projectEvalAnswers(doc)).toEqual(answers);
});
