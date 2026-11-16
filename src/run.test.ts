import * as p from '@clack/prompts';
import { describe, expect, it, vi } from 'vitest';
import { run } from './run.ts';

vi.mock('@clack/prompts', () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  cancel: vi.fn(),
  isCancel: vi.fn(() => false),
  multiselect: vi.fn(),
}));

describe('run', () => {
  it('selects every component without prompting when not interactive', async () => {
    const selected = await run({ interactive: false, dryRun: true });

    expect(selected).toEqual(['hooks', 'rules', 'skills']);
    expect(p.multiselect).not.toHaveBeenCalled();
  });
});
