import type { Scope } from './catalog/types.ts';

export const SDLC_PLUGINS = ['fd3', 'code-review', 'dev-kit', 'pr-proof', 'tester'] as const;
export const BROWSER_RUNTIME = 'agent-browser-runtime';

export interface SelectionReadiness {
  /** A local CLI and browser launch were verified independently of this installation. */
  agentBrowser?: boolean;
}

export interface ItemRef {
  id: string;
  scope: Scope;
}

export interface SelectionDependency {
  id: string;
  scope: Scope;
  requires: ItemRef;
}

type Placement = ReadonlyMap<string, Scope>;
type IsAvailable = (item: ItemRef) => boolean;

interface ReconcileOptions {
  available: IsAvailable;
  /** Items explicitly selected or moved by the current action can enable their prerequisites. */
  requested: ReadonlySet<string>;
  readiness?: SelectionReadiness;
}

export function requiredItems({ id, scope }: ItemRef, readiness?: SelectionReadiness): ItemRef[] {
  if (id === 'ai-sdlc') return SDLC_PLUGINS.map((id) => ({ id, scope }));
  if (id === 'agent-browser' && !readiness?.agentBrowser)
    return [{ id: BROWSER_RUNTIME, scope: 'global' }];
  if (id === 'web-search-rule' || id === 'claude-no-web-fetch') return [{ id: 'firecrawl', scope }];
  return [];
}

/** Reconcile a proposed selection atomically, recording each automatic change. */
export function reconcilePlacement(
  proposed: Placement,
  { available, requested, readiness }: ReconcileOptions,
) {
  const selected = new Map(proposed);
  const added: SelectionDependency[] = [];
  const removed: SelectionDependency[] = [];

  for (const id of requested) {
    const scope = selected.get(id);
    if (!scope) continue;
    const requirements = requiredItems({ id, scope }, readiness);
    // A group toggle can request two entries at once. Respect an explicit choice of scope.
    if (
      !requirements.every(
        (ref) =>
          available(ref) &&
          (!requested.has(ref.id) || !proposed.has(ref.id) || proposed.get(ref.id) === ref.scope),
      )
    )
      continue;

    for (const requires of requirements) {
      if (selected.get(requires.id) === requires.scope) continue;
      selected.set(requires.id, requires.scope);
      added.push({ id, scope, requires });
    }
  }

  // Recheck remaining dependencies when removal of one entry invalidates another.
  for (let changed = true; changed; ) {
    changed = false;
    for (const [id, scope] of selected) {
      const missing = requiredItems({ id, scope }, readiness).filter(
        (ref) => selected.get(ref.id) !== ref.scope,
      );
      if (!missing.length) continue;
      selected.delete(id);
      removed.push(...missing.map((requires) => ({ id, scope, requires })));
      changed = true;
    }
  }
  return { selected, added, removed };
}
