import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PAYLOAD_DIR } from '../target.ts';
import { CATEGORIES, ITEMS } from './catalog.ts';

const payload = (path: string) => fileURLToPath(new URL(path, PAYLOAD_DIR));

describe('catalog', () => {
  it('has unique item ids', () => {
    const ids = ITEMS.map((item) => item.id);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives every category at least one item', () => {
    for (const category of CATEGORIES) {
      expect(
        ITEMS.some((item) => item.category === category.id),
        category.id,
      ).toBe(true);
    }
  });

  it('gives every item at least one scope', () => {
    for (const item of ITEMS) {
      expect(item.scopes.length, item.id).toBeGreaterThan(0);
    }
  });

  it('ships every file, hook script and status line it references', () => {
    for (const item of ITEMS) {
      if (item.kind !== 'files') continue;
      const paths = [
        ...item.files,
        ...(item.hooks ?? []).map((h) => h.script),
        item.statusLine?.script ?? [],
      ].flat();
      for (const path of paths) {
        expect(existsSync(payload(path)), `${item.id}: ${path}`).toBe(true);
        expect(item.files, `${item.id} must copy ${path}`).toContain(path);
      }
      for (const fragment of item.claudeMd ?? []) {
        expect(existsSync(payload(fragment)), `${item.id}: ${fragment}`).toBe(true);
      }
    }
  });
});
