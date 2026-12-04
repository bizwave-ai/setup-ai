import { describe, expect, it } from 'vitest';
import { upsertSections } from './claude-md.ts';

const pnpm = { id: 'pnpm', body: '## pnpm\n\n- use pnpm\n' };
const commits = { id: 'commits', body: '## Commits\n\n- surgical' };

describe('upsertSections', () => {
  it('starts an empty file with marked sections', () => {
    expect(upsertSections('', [pnpm, commits])).toBe(
      [
        '<!-- setup-ai:pnpm -->',
        '## pnpm',
        '',
        '- use pnpm',
        '<!-- /setup-ai:pnpm -->',
        '',
        '<!-- setup-ai:commits -->',
        '## Commits',
        '',
        '- surgical',
        '<!-- /setup-ai:commits -->',
        '',
      ].join('\n'),
    );
  });

  it('appends after the user text and leaves it as it was', () => {
    const doc = upsertSections('# My rules\n\nBe kind.\n\n\n', [pnpm]);

    expect(doc.startsWith('# My rules\n\nBe kind.\n\n<!-- setup-ai:pnpm -->')).toBe(true);
  });

  it('replaces a section in place and keeps the others and the user text around it', () => {
    const first = upsertSections('intro\n', [pnpm, commits]);
    const doc = `${first}outro\n`;

    const next = upsertSections(doc, [{ id: 'pnpm', body: '## pnpm\n\n- always pnpm' }]);

    expect(next).toContain('- always pnpm');
    expect(next).not.toContain('- use pnpm');
    expect(next.indexOf('setup-ai:pnpm')).toBeLessThan(next.indexOf('setup-ai:commits'));
    expect(next.startsWith('intro\n')).toBe(true);
    expect(next.endsWith('outro\n')).toBe(true);
  });

  it('appends a fresh section when the old one lost its end marker', () => {
    const doc = upsertSections('<!-- setup-ai:pnpm -->\nold\n', [pnpm]);

    expect(doc.startsWith('<!-- setup-ai:pnpm -->\nold\n\n')).toBe(true);
    expect(doc.endsWith('- use pnpm\n<!-- /setup-ai:pnpm -->\n')).toBe(true);
  });

  it('merges with only the previous managed section body', () => {
    const doc = `${upsertSections('before\n', [pnpm, commits])}after\n`;
    const next = upsertSections(doc, [
      {
        id: 'pnpm',
        body: '',
        merge: (previous) => `${previous?.trim()}\n- updated`,
      },
    ]);

    expect(next).toContain('- use pnpm\n- updated\n<!-- /setup-ai:pnpm -->');
    expect(next).toContain('<!-- setup-ai:commits -->\n## Commits');
    expect(next.startsWith('before\n')).toBe(true);
    expect(next.endsWith('after\n')).toBe(true);
  });

  it('changes nothing the second time', () => {
    const once = upsertSections('intro\n', [pnpm, commits]);

    expect(upsertSections(once, [pnpm, commits])).toBe(once);
  });
});
