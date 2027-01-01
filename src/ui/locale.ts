import type { Scope } from '../catalog/types.ts';

export function detectLocale(env: NodeJS.ProcessEnv) {
  const value =
    env.SETUP_AI_LANG ||
    env.LC_ALL ||
    env.LC_MESSAGES ||
    env.LANG ||
    Intl.DateTimeFormat().resolvedOptions().locale;
  return /^pl(?:$|[-_.@])/i.test(value) ? 'pl' : 'en';
}

export const scopeName = (scope: Scope) =>
  scope === 'project' ? t('Projekt', 'Project') : t('Globalnie', 'Global');

export let locale = detectLocale(process.env);

export function switchLocale() {
  locale = locale === 'pl' ? 'en' : 'pl';
}

export function t(pl: string, en: string) {
  return locale === 'pl' ? pl : en;
}
