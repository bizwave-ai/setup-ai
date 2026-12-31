import type { Item, Scope } from '../catalog/types.ts';
import {
  BROWSER_RUNTIME,
  reconcilePlacement,
  SDLC_PLUGINS,
  type SelectionDependency,
  type SelectionReadiness,
} from '../dependencies.ts';
import { AGENT_LABELS, PERSONAL_SECTION, placementChoices, type Selection } from '../selection.ts';
import { preview } from './copy.ts';
import { t } from './locale.ts';

export interface Context {
  selection: Selection;
  projectDir: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  personalDocument?: Item;
  personalExists: boolean;
  readiness?: SelectionReadiness;
}

export function choices(c: Context, selection: Selection) {
  return placementChoices(
    selection,
    c.projectDir,
    c.env,
    c.platform,
    c.personalDocument,
    c.readiness,
  );
}

type Row = ReturnType<ReturnType<typeof placementChoices>['rows']>[number];

interface Entry {
  id: string;
  item: Item;
  targets: Partial<Record<Scope, Row>>;
  scope?: Scope;
  preferred: Scope;
  extraDetails?: () => string[];
}

export interface Group {
  titles: [string, string];
  entries: Entry[];
  children?: Group[];
}

function groups(all: Entry[]) {
  const rule = all.filter((e) => e.id === 'ai-sdlc');
  const plugins = rule.length
    ? all.filter((e) => (SDLC_PLUGINS as readonly string[]).includes(e.id))
    : [];
  const group = (pl: string, en: string, ...categories: string[]): Group => ({
    titles: [pl, en],
    entries: all.filter(
      (e) => categories.includes(e.item.category) && !plugins.includes(e) && !rule.includes(e),
    ),
  });
  const sdlc: Group = {
    titles: ['AI SDLC', 'AI SDLC'],
    entries: [...rule, ...plugins],
    children: [
      { titles: ['Reguły', 'Rules'], entries: rule },
      { titles: ['Pluginy', 'Plugins'], entries: plugins },
    ].filter((g) => g.entries.length) as Group[],
  };
  return [
    group('Inżynieria', 'Engineering', 'engineering-rules'),
    sdlc,
    group(
      rule.length ? 'Pozostałe pluginy' : 'Pluginy',
      rule.length ? 'Other plugins' : 'Plugins',
      'engineering-plugins',
    ),
    group('Planowanie', 'Planning', 'process-flow'),
    group('Kontekst i narzędzia', 'Context and tools', 'context-saving', 'tool-call-hygiene'),
    group('Wyszukiwanie kodu', 'Code search', 'code-search'),
    group('Serwery MCP', 'MCP servers', 'mcp-servers'),
    group('Skille', 'Skills', 'skills'),
    group('Bezpieczeństwo', 'Security', 'security-hooks'),
    group('Wygoda pracy', 'Conveniences', 'conveniences', 'output-style', 'event-logger'),
    group('Ustawienia Claude', 'Claude settings', 'claude-settings'),
    group('Profil osobisty', 'Personal profile', 'personal'),
  ].filter((g) => g.entries.length);
}

export function catalog(context: Context, selection: Selection) {
  const source = choices(context, selection);
  const entries = new Map<string, Entry>();
  for (const scope of ['project', 'global'] as const) {
    for (const row of source.rows(scope, true)) {
      const id = row.value;
      const entry: Entry = entries.get(id) ?? { id, item: row.item, targets: {}, preferred: scope };
      entry.targets[scope] = row;
      if (
        row.checked &&
        (id !== PERSONAL_SECTION || context.personalExists || selection.globalItems?.includes(id))
      )
        entry.scope = entry.preferred = scope;
      entries.set(id, entry);
    }
  }
  const all = [...entries.values()];
  const collegium = entries.get('collegium');
  if (collegium && source.agents.length > 1) {
    collegium.extraDetails = () => [
      t('Polecany przy kilku harnessach.', 'Recommended when using several harnesses.'),
    ];
  }
  const onePassword = entries.get('1password-rule');
  if (onePassword) {
    onePassword.extraDetails = () => {
      const hookScope = entries.get('security-hooks')?.scope;
      return [
        hookScope
          ? t(
              `Hooki ochronne w wyborze · ${hookScope === 'project' ? 'Projekt' : 'Globalnie'}`,
              `Protective hooks selected · ${hookScope === 'project' ? 'Project' : 'Global'}`,
            )
          : t('Hooki ochronne nie są zaznaczone.', 'Protective hooks are not selected.'),
      ];
    };
  }
  const browser = entries.get('agent-browser');
  if (browser) {
    browser.extraDetails = () =>
      context.readiness?.agentBrowser
        ? [t('Dostępny CLI i Chromium.', 'CLI and Chromium are available.')]
        : [
            t(
              'Brak potwierdzenia działania CLI i Chromium.',
              'A working CLI and Chromium could not be verified.',
            ),
          ];
  }

  function reconcile(requested: ReadonlySet<string>) {
    const proposed = new Map(all.flatMap(({ id, scope }) => (scope ? [[id, scope] as const] : [])));
    const { selected, added, removed } = reconcilePlacement(proposed, {
      available: ({ id, scope }) => Boolean(entries.get(id)?.targets[scope]),
      requested,
      readiness: context.readiness,
    });
    for (const entry of all) {
      entry.scope = selected.get(entry.id);
      if (entry.scope) entry.preferred = entry.scope;
    }
    return [...added.map(addedNotice), ...removed.map(removedNotice)].join(' · ');
  }
  function assign(batch: Entry[], scope?: Scope) {
    const enable = scope !== undefined || !batch.every((e) => e.scope);
    const firecrawl = entries.get('firecrawl')?.scope;
    for (const entry of batch) {
      if (scope && !entry.targets[scope]) continue;
      if (scope) entry.preferred = scope;
      else if (enable && entry.id === 'claude-no-web-fetch' && firecrawl)
        entry.preferred = firecrawl;
      entry.scope = enable ? entry.preferred : undefined;
    }
    const webFetch = entries.get('claude-no-web-fetch');
    const followed =
      scope &&
      webFetch?.scope &&
      batch.some((e) => e.id === 'firecrawl') &&
      webFetch.scope !== scope;
    if (followed) webFetch.scope = scope;
    const notice = reconcile(new Set(enable ? batch.map(({ id }) => id) : []));
    return followed
      ? t(
          'Przeniesiono wyłączenie WebFetch razem z Firecrawl.',
          'Moved the WebFetch setting with Firecrawl.',
        )
      : notice;
  }
  const ids = (scope: Scope) => all.filter((e) => e.scope === scope).map((e) => e.id);
  return {
    groups: groups(all),
    initialNotice: reconcile(
      new Set(
        all
          .filter(
            ({ scope, id }) =>
              scope &&
              (id !== 'agent-browser' ||
                selection.globalItems === undefined ||
                selection.globalItems.includes(BROWSER_RUNTIME)),
          )
          .map(({ id }) => id),
      ),
    ),
    assign,
    result: () => ({ ...selection, globalItems: ids('global'), projectItems: ids('project') }),
  };
}

export function describe(entry: Entry) {
  const { id, item, targets, scope, preferred } = entry;
  const { title, detail } = preview(id, item.label);
  const destinations = (['project', 'global'] as const).flatMap((s) => {
    const row = targets[s];
    if (!row) return [];
    const label = s === 'project' ? t('Projekt', 'Project') : t('Globalnie', 'Global');
    return [
      (preferred === s ? '› ' : '  ') +
        label +
        ' · ' +
        row.consumers.map((a) => AGENT_LABELS[a]).join(', '),
    ];
  });
  if (item.kind === 'plugin' && targets.project)
    destinations.push(
      t('Marketplace i pamięć podręczna użytkownika.', 'Uses user marketplace and cache.'),
    );
  if (entry.extraDetails) destinations.push(...entry.extraDetails());
  return {
    title,
    detail,
    extra: destinations,
    badge: scope === 'project' ? t('Projekt', 'Project') : scope ? t('Globalnie', 'Global') : '—',
  };
}

function addedNotice({ id, requires }: SelectionDependency): string {
  if (requires.id === 'firecrawl')
    return t(
      'Dostosowano Firecrawl i regułę wyszukiwania do zakresu WebFetch.',
      'Enabled or moved Firecrawl and its rule to match WebFetch.',
    );
  if (requires.id === BROWSER_RUNTIME) {
    return t(
      'Włączono globalne CLI Agent Browser i pobranie Chromium dla skilla.',
      'Enabled the global Agent Browser CLI and Chromium download for the skill.',
    );
  }
  return t(
    `Dostosowano plugin ${requires.id} do ${id}.`,
    `Moved or enabled plugin ${requires.id} to match ${id}.`,
  );
}

function removedNotice({ requires }: SelectionDependency): string {
  if (requires.id === 'firecrawl')
    return t(
      'Pominięto wyłączenie WebFetch. Wymaga Firecrawl w tym samym zakresie.',
      'Skipped disabling WebFetch. Requires Firecrawl in the same scope.',
    );
  if (requires.id === BROWSER_RUNTIME) {
    return t(
      'Wyłączono skill Agent Browser. Wymaga działającego CLI i Chromium.',
      'Disabled the Agent Browser skill. It requires a working CLI and Chromium.',
    );
  }
  return t(
    `Wyłączono regułę AI SDLC. Brak ${requires.id} w tym zakresie.`,
    `AI SDLC rule disabled. Missing ${requires.id} in this scope.`,
  );
}
