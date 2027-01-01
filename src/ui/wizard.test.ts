import { createTestApp } from 'tui';
import { expect, it, vi } from 'vitest';
import { CATEGORY_IDS, PLACEMENT_IDS, type Selection } from '../selection.ts';
import { type Context, catalog } from './catalog.ts';
import { copy } from './copy.ts';
import { detectLocale, t } from './locale.ts';
import { input, languageGrid } from './prompts.ts';
import { wizard } from './wizard.ts';

const context: Context = {
  selection: { categories: CATEGORY_IDS, global: [], agents: ['claude', 'codex', 'omp'] },
  projectDir: '/repo',
  env: { HOME: '/unused' },
  platform: 'darwin',
  personalExists: false,
};

function setup(overrides: Partial<Selection> = {}) {
  const done = vi.fn();
  const app = createTestApp({
    ...wizard({ ...context, selection: { ...context.selection, ...overrides } }, done),
    columns: 104,
    rows: 26,
  });
  const press = (...keys: string[]) => {
    for (const key of keys) app.press(key);
  };
  press('end', 'end');
  return { app, press, done, screen: () => app.screen().join('\n') };
}

it('covers every selectable item exactly once and has bilingual previews', () => {
  const groups = catalog(context, context.selection).groups;
  expect(groups.flatMap((g) => g.entries.map((e) => e.id)).sort()).toEqual(
    [...PLACEMENT_IDS].sort(),
  );
  for (const id of PLACEMENT_IDS) {
    expect(
      copy[id]?.slice(2).every((s) => s.split('. ').length >= 2),
      id,
    ).toBe(true);
  }
});

it('keeps the plugins after disabling rules and removes the entire group together', () => {
  const { press, done } = setup();
  press('down', 'enter', 'space', 'end');
  const result = done.mock.calls[0]?.[0];
  expect(result.projectItems).not.toContain('ai-sdlc');
  expect(result.projectItems).toContain('fd3');
  press('escape', 'space', 'space', 'end');
  expect(done.mock.calls[1]?.[0].projectItems).not.toContain('fd3');
});

it('disables the rule with a notice when a plugin moves, then repairs its dependencies', () => {
  const { press, done, screen } = setup();
  press('down', 'enter', 'down', 'enter', 'right');
  expect(screen()).toContain(t('Wyłączono regułę', 'rule disabled'));
  press('end');
  expect(done.mock.calls[0]?.[0].projectItems).not.toContain('ai-sdlc');
  expect(done.mock.calls[0]?.[0].globalItems).toContain('fd3');
  press('escape', 'up', 'space', 'end');
  expect(done.mock.calls[1]?.[0].projectItems).toEqual(expect.arrayContaining(['ai-sdlc', 'fd3']));
  expect(done.mock.calls[1]?.[0].globalItems).not.toContain('fd3');
});

it('disables the rule when the plugin group is switched off', () => {
  const { press, done } = setup();
  press('down', 'enter', 'down', 'space', 'end');
  const project = done.mock.calls[0]?.[0].projectItems;
  expect(project).not.toContain('ai-sdlc');
  expect(project).not.toContain('tester');
  expect(project).toContain('anti-slop');
});

it('uses one assignment even when the profile starts globally', () => {
  const { press, done } = setup({ globalItems: ['how-i-work'], projectItems: [] });
  press('enter', 'left', 'end');
  expect(done).toHaveBeenCalledWith(
    expect.objectContaining({ projectItems: ['how-i-work'], globalItems: [] }),
  );
});

it('keeps project restrictions, mouse selection, locale switching and compact layout', () => {
  const { app, screen, press, done } = setup({ agents: ['codex'], scope: 'project' });
  expect(screen()).not.toContain('AI SDLC');
  app.click(12, 5);
  app.resize(62, 23);
  expect(screen()).toContain(t('Agent sam', 'The agent'));
  press('f2');
  expect(screen()).toContain(t('Agent sam', 'The agent'));
  press('f2', 'right', 'end');
  expect(done.mock.calls[0]?.[0].globalItems).toEqual([]);
});

it('uses a placeholder only after Tab, then keeps the cursor after the suggestion', () => {
  const done = vi.fn();
  const app = createTestApp({
    ...input({ message: 'Test', placeholder: 'pl, en' }, done),
    columns: 60,
    rows: 15,
  });
  app.press('enter');
  expect(done).toHaveBeenCalledWith('');
  app.press('tab');
  app.type(', fr');
  app.press('enter');
  expect(done).toHaveBeenLastCalledWith('pl, en, fr');
});

it('edits one language without changing the others', () => {
  const done = vi.fn();
  const app = createTestApp({ ...languageGrid(['pl', 'en'], done), columns: 80, rows: 15 });
  app.press('down');
  app.press('left');
  app.press('enter');
  expect(done).toHaveBeenCalledWith({
    languages: ['pl', 'en'],
    uses: {
      conversation: 'pl',
      commits: 'pl',
      pullRequests: 'en',
      code: 'en',
      docs: 'en',
      pages: 'en',
    },
  });
});

it('respects locale precedence', () => {
  expect(detectLocale({ LC_MESSAGES: 'pl_PL.UTF-8', LANG: 'en_US' })).toBe('pl');
  expect(detectLocale({ LC_ALL: 'C', LANG: 'pl' })).toBe('en');
  expect(detectLocale({ SETUP_AI_LANG: 'pl', LC_ALL: 'C' })).toBe('pl');
});

it('changes scope using Tab, leaves unchecked items unchecked, and only advances from Dalej', () => {
  const { press, done, screen } = setup({ globalItems: [], projectItems: [] });
  press('tab', 'enter', 'tab');
  expect(done).not.toHaveBeenCalled();
  expect(screen()).toContain(t('(Globalnie)', '(Global)'));
  press('end');
  expect(done).toHaveBeenLastCalledWith(
    expect.objectContaining({ globalItems: [], projectItems: [] }),
  );
  press('home', 'space', 'shift+tab');
  expect(screen()).toContain(t('Projekt', 'Project'));
  press('end');
  expect(done).toHaveBeenLastCalledWith(
    expect.objectContaining({ globalItems: [], projectItems: ['how-i-work'] }),
  );
});

it('undoes a dependency change and preserves selections when going back', () => {
  const { press, done, screen } = setup();
  press('down', 'enter', 'down', 'enter', 'right');
  expect(screen()).toContain(t('[ Cofnij ]', '[ Undo ]'));
  press('home', 'up', 'enter');
  expect(screen()).toContain(t('Cofnięto zmianę', 'Selection change undone'));
  press('escape', 'escape', 'escape', 'end', 'end');
  expect(done).toHaveBeenLastCalledWith(
    expect.objectContaining({
      projectItems: expect.arrayContaining(['ai-sdlc', 'fd3']),
      globalItems: expect.not.arrayContaining(['fd3']),
    }),
  );
});

it('keeps multiline draft content and offers keyboard submission without special terminal support', () => {
  const done = vi.fn();
  const app = createTestApp({
    ...input({ message: 'Notes', initialValue: 'First line', multiline: true }, done),
    columns: 40,
    rows: 15,
  });
  app.press('end');
  app.press('enter');
  app.type('Second line');
  expect(done).not.toHaveBeenCalled();
  app.press('f10');
  expect(done).toHaveBeenCalledWith('First line\nSecond line');
});

it('scrolls to the last line of a long interview question on a 40x15 screen', () => {
  const app = createTestApp({
    ...input(
      { message: 'Your answer' },
      vi.fn(),
      `${'Question text. '.repeat(60)}\nLast sentence.`,
    ),
    columns: 40,
    rows: 15,
  });
  expect(app.screen().join('\n')).not.toContain('Last sentence.');
  for (let n = 0; n < 20; n++) app.press('pagedown');
  expect(app.screen().join('\n')).toContain('Last sentence.');
});

it('places Next first and advances with a single click or End', () => {
  const app = createTestApp({ ...wizard(context, vi.fn()), columns: 140, rows: 42 });
  expect(app.screen()[40]?.trimStart()).toMatch(/^\[ (Next|Dalej) \] {2}\[ (Cancel|Anuluj) \]/);
  app.click(4, 40);
  expect(app.screen().join('\n')).toContain('2/8');
  app.press('end');
  expect(app.screen().join('\n')).toContain('3/8');
});

it('moves the optional WebFetch setting with Firecrawl and drops it on deselection', () => {
  const model = catalog(context, {
    ...context.selection,
    globalItems: ['firecrawl', 'claude-no-web-fetch'],
    projectItems: [],
  });
  const servers = model.groups.flatMap((g) => g.entries).filter((e) => e.id === 'firecrawl');
  expect(model.assign(servers, 'project')).toContain('WebFetch');
  expect(model.result().projectItems).toEqual(['firecrawl', 'claude-no-web-fetch']);
  expect(model.assign(servers)).toContain('WebFetch');
  expect(model.result().projectItems).toEqual([]);
});
