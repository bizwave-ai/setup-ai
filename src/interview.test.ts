import { describe, expect, it, vi } from 'vitest';
import {
  type Interviewer,
  type InterviewUi,
  interview,
  MAX_QUESTIONS,
  personalSectionPath,
  type Review,
  type Turn,
} from './interview.ts';

function scripted(turns: Turn[]) {
  const sent: [string, string | undefined][] = [];
  const claude: Interviewer = async (message, sessionId) => {
    sent.push([message, sessionId]);
    const turn = turns.shift();
    if (!turn) throw new Error('script ran out');
    return { sessionId: 's1', turn };
  };
  return { claude, sent };
}

function ui(answers: string[], reviews: Review[]): InterviewUi {
  return {
    ask: vi.fn(async () => answers.shift() ?? ''),
    review: vi.fn(async (): Promise<Review> => reviews.shift() ?? { action: 'accept' }),
    thinking: (work) => work,
  };
}

const ask = (question: string): Turn => ({ status: 'ask', question });
const done = (section: string): Turn => ({ status: 'done', section });

describe('interview', () => {
  it('relays answers in one session and returns the accepted section', async () => {
    const { claude, sent } = scripted([ask('Role?'), ask('Stack?'), done('## About me')]);

    const section = await interview(claude, ui(['backend dev', ''], []));

    expect(section).toBe('## About me');
    expect(sent).toEqual([
      ['Start the interview.', undefined],
      ['backend dev', 's1'],
      ['(The user skipped this question.)', 's1'],
    ]);
  });

  it('sends feedback and shows the revised section', async () => {
    const { claude, sent } = scripted([done('v1'), done('v2')]);

    const section = await interview(
      claude,
      ui([], [{ action: 'revise', feedback: 'shorter' }, { action: 'accept' }]),
    );

    expect(section).toBe('v2');
    expect(sent.at(-1)).toEqual(['Revise the section: shorter', 's1']);
  });

  it('keeps asking when Claude says done without a section', async () => {
    const { claude, sent } = scripted([{ status: 'done' }, done('## About me')]);
    const answers = ui(['backend dev'], []);

    const section = await interview(claude, answers);

    expect(section).toBe('## About me');
    expect(answers.ask).toHaveBeenCalledWith('Anything else?', undefined);
    expect(sent.at(-1)).toEqual(['backend dev', 's1']);
  });

  it('returns nothing when the user skips the section', async () => {
    const { claude } = scripted([done('v1')]);

    expect(await interview(claude, ui([], [{ action: 'skip' }]))).toBeUndefined();
  });

  it('asks for the section once the questions run out, then gives up', async () => {
    const { claude, sent } = scripted(
      Array.from({ length: MAX_QUESTIONS + 2 }, () => ask('More?')),
    );

    await expect(interview(claude, ui([], []))).rejects.toThrow('did not finish');
    expect(sent.at(-1)?.[0]).toContain('No more questions');
  });
});

describe('personalSectionPath', () => {
  it('sits beside the profile, or in the config home without one', () => {
    expect(personalSectionPath('/dots/setup-ai.json')).toBe('/dots/personal.md');
    expect(personalSectionPath(undefined, { XDG_CONFIG_HOME: '/xdg' })).toBe(
      '/xdg/setup-ai/personal.md',
    );
  });
});
