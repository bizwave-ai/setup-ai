/** What the agent writes, each in the language the user picks for it. */
export const LANGUAGE_USES = [
  { key: 'conversation', label: 'Conversation with me' },
  { key: 'commits', label: 'Commit messages' },
  { key: 'pullRequests', label: 'PR titles and descriptions' },
  { key: 'code', label: 'Code, identifiers and comments' },
  { key: 'docs', label: 'Documentation (README, docs/)' },
  { key: 'pages', label: 'Generated pages and reports (code-story, artifacts)' },
] as const;

export type LanguageUse = (typeof LANGUAGE_USES)[number]['key'];

/** ISO 639-1 codes the user picked from, then the code for each use. */
export interface LanguageAnswers {
  languages: string[];
  uses: Record<LanguageUse, string>;
}

const english = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
const letters = 'abcdefghijklmnopqrstuvwxyz';

let names: Map<string, string> | undefined;

/** Every name a language goes by, lowercased: its code, its English name and its own name. */
function languageNames(): Map<string, string> {
  if (names) return names;
  names = new Map();
  for (const first of letters) {
    for (const second of letters) {
      const code = first + second;
      const name = english.of(code);
      // Unknown codes come back as undefined, or as the code itself on some ICU builds.
      if (!name || name.toLowerCase() === code) continue;
      const own = new Intl.DisplayNames([code], { type: 'language', fallback: 'none' }).of(code);
      for (const alias of [code, name, own]) {
        if (alias) names.set(normalize(alias), code);
      }
    }
  }
  return names;
}

function normalize(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
}

/** `"polski, English"` → `['pl', 'en']`; whatever matches no language lands in `unknown`. */
export function parseLanguages(input: string): { codes: string[]; unknown: string[] } {
  const codes: string[] = [];
  const unknown: string[] = [];
  for (const entry of input.split(',').map((part) => part.trim())) {
    if (!entry) continue;
    const code = languageNames().get(normalize(entry));
    if (!code) unknown.push(entry);
    else if (!codes.includes(code)) codes.push(code);
  }
  return { codes, unknown };
}

export function languageName(code: string): string {
  return english.of(code) ?? code;
}

/** Conversation in the first language; the rest in English when listed, as most repos expect. */
export function defaultLanguageFor(use: LanguageUse, languages: readonly string[]): string {
  const [first = 'en'] = languages;
  if (use === 'conversation') return first;
  return languages.includes('en') ? 'en' : first;
}

export function languageSection({ uses }: LanguageAnswers): string {
  const rows = LANGUAGE_USES.map(({ key, label }) => `| ${label} | ${languageName(uses[key])} |`);
  return [
    '## Language',
    '',
    'Write each of these in its language:',
    '',
    '| What | Language |',
    '| --- | --- |',
    ...rows,
    '',
    "A project's own rules on language take precedence over this table.",
  ].join('\n');
}

export function parseLanguageAnswers(raw: string, path: string): LanguageAnswers {
  const data = JSON.parse(raw) as Partial<LanguageAnswers>;
  const valid =
    Array.isArray(data.languages) &&
    data.uses &&
    LANGUAGE_USES.every(({ key }) => typeof data.uses?.[key] === 'string');
  if (!valid) throw new Error(`${path}: expected languages and a language for each use`);
  return data as LanguageAnswers;
}
