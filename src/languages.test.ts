import { describe, expect, it } from 'vitest';
import { defaultLanguageFor, languageSection, parseLanguages } from './languages.ts';

describe('parseLanguages', () => {
  it('reads English names, own names and codes, case and accents aside', () => {
    expect(parseLanguages('Polish, deutsch, ES, Francais')).toEqual({
      codes: ['pl', 'de', 'es', 'fr'],
      unknown: [],
    });
  });

  it('lists each language once however it is written', () => {
    expect(parseLanguages('polski, pl, Polish').codes).toEqual(['pl']);
  });

  it('reports entries that name no language', () => {
    expect(parseLanguages('English, Elvish, ,').unknown).toEqual(['Elvish']);
  });
});

describe('defaultLanguageFor', () => {
  it('talks in the first language and writes in English when English is listed', () => {
    expect(defaultLanguageFor('conversation', ['pl', 'en'])).toBe('pl');
    expect(defaultLanguageFor('commits', ['pl', 'en'])).toBe('en');
  });

  it('writes in the first language when English is not listed', () => {
    expect(defaultLanguageFor('docs', ['de', 'fr'])).toBe('de');
  });
});

describe('languageSection', () => {
  it('names the language for each kind of text', () => {
    const section = languageSection({
      languages: ['pl', 'en'],
      uses: {
        conversation: 'pl',
        commits: 'en',
        pullRequests: 'en',
        code: 'en',
        docs: 'pl',
        pages: 'pl',
      },
    });

    expect(section).toContain('| Conversation with me | Polish |');
    expect(section).toContain('| Commit messages | English |');
    expect(section).toContain('| Documentation (README, docs/) | Polish |');
    expect(section.startsWith('## Language\n')).toBe(true);
  });
});
