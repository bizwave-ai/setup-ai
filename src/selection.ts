import { CATEGORIES, ITEMS } from './catalog/catalog.ts';
import type { CategoryId, Item, Scope } from './catalog/types.ts';
import { resolveTarget, type Target } from './target.ts';

export interface Selection {
  categories: readonly CategoryId[];
  /** Categories to install globally; the rest go to the project. */
  global: readonly CategoryId[];
}

export interface PlannedItem {
  item: Item;
  target: Target;
  /** True when the item cannot go where its category was sent. */
  forced: boolean;
}

export const CATEGORY_IDS: readonly CategoryId[] = CATEGORIES.map((c) => c.id);

export function isCategoryId(value: string): value is CategoryId {
  return (CATEGORY_IDS as readonly string[]).includes(value);
}

/** Categories where the project/global choice changes anything. */
export function scopeChoices(categories: readonly CategoryId[]): CategoryId[] {
  return categories.filter((id) =>
    ITEMS.some((item) => item.category === id && item.scopes.length > 1),
  );
}

export function resolveItems(
  selection: Selection,
  projectDir: string,
  env: NodeJS.ProcessEnv = process.env,
): PlannedItem[] {
  return ITEMS.filter((item) => selection.categories.includes(item.category)).map((item) => {
    const wanted: Scope = selection.global.includes(item.category) ? 'global' : 'project';
    const scope = item.scopes.includes(wanted) ? wanted : (item.scopes[0] ?? wanted);
    return { item, target: resolveTarget(scope, projectDir, env), forced: scope !== wanted };
  });
}
