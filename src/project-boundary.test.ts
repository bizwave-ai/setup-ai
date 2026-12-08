import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertProjectWrites } from './project-boundary.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'setup-ai-boundary-'));
  roots.push(root);
  const project = join(root, 'project');
  const outside = join(root, 'outside');
  mkdirSync(project);
  mkdirSync(outside);
  return { project, outside };
}

describe('assertProjectWrites', () => {
  it('accepts missing paths and a dangling project-local alias', () => {
    const { project } = fixture();
    symlinkSync('AGENTS.md', join(project, 'CLAUDE.md'));
    expect(() =>
      assertProjectWrites(project, [
        join(project, 'CLAUDE.md'),
        join(project, '.claude', 'settings.json'),
      ]),
    ).not.toThrow();
  });

  it('accepts an absolute link that points back inside the project', () => {
    const { project } = fixture();
    mkdirSync(join(project, 'real-claude'));
    symlinkSync(join(project, 'real-claude'), join(project, '.claude'));
    expect(() =>
      assertProjectWrites(project, [join(project, '.claude', 'settings.json')]),
    ).not.toThrow();
  });

  it('rejects escaping paths, ancestors and dangling leaf referents', () => {
    const { project, outside } = fixture();
    symlinkSync(outside, join(project, 'escape'));
    symlinkSync(join(outside, 'missing'), join(project, 'leaf'));
    for (const path of [
      join(outside, 'file'),
      join(project, 'escape', 'file'),
      join(project, 'leaf'),
    ]) {
      expect(() => assertProjectWrites(project, [path])).toThrow('Project write escapes');
    }
  });

  it('rejects escaping backups and hard-linked destinations', () => {
    const { project, outside } = fixture();
    const target = join(project, 'settings.json');
    writeFileSync(target, '{}');
    symlinkSync(join(outside, 'backup'), `${target}.bak-setup-ai`);
    expect(() => assertProjectWrites(project, [target])).toThrow('Project write escapes');
    rmSync(`${target}.bak-setup-ai`);
    rmSync(target);
    const file = join(outside, 'file');
    writeFileSync(file, 'outside');
    linkSync(file, target);
    expect(() => assertProjectWrites(project, [target])).toThrow('multiple hard links');
  });
});
