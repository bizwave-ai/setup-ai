import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ITEMS } from '../catalog/catalog.ts';
import type { Agent, FilesItem } from '../catalog/types.ts';
import { BACKUP_SUFFIX } from '../fs.ts';
import { globalTarget, resolveTarget, type Target } from '../target.ts';
import { FileInstaller } from './files.ts';

const agentTarget = (agent: Agent, dir: string) =>
  globalTarget({ agent, name: agent, dir, env: {}, mcpConfig: join(dir, 'mcp') }, '/proj');

const item: FilesItem = {
  kind: 'files',
  id: 'security-hooks',
  category: 'security-hooks',
  label: 'Security hooks',
  scopes: ['project', 'global'],
  files: ['hooks/protect-secrets.js', 'rules/comments.md'],
  claudeMd: ['claude-md/1password.md'],
  hooks: [
    { event: 'PreToolUse', matcher: 'Read', run: 'node', script: 'hooks/protect-secrets.js' },
  ],
};

const projectItemWithSettings: FilesItem = {
  kind: 'files',
  id: 'ai-docs',
  category: 'engineering-rules',
  label: 'AI documentation',
  scopes: ['project'],
  files: [],
  settings: { plansDirectory: '.ai/plans' },
};

const installer = new FileInstaller();
const log = () => {};
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'setup-ai-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('FileInstaller', () => {
  it('copies files, marks hooks executable and registers them with a portable project path', async () => {
    const target = resolveTarget('project', root);

    await installer.install(item, target, { log });

    expect((await stat(join(root, '.claude/hooks/protect-secrets.js'))).mode & 0o777).toBe(0o755);
    expect((await stat(join(root, '.claude/rules/comments.md'))).mode & 0o111).toBe(0);
    const settings = JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8'));
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toBe(
      'node "$CLAUDE_PROJECT_DIR"/.claude/hooks/protect-secrets.js',
    );
    expect(await readFile(join(root, '.claude/CLAUDE.md'), 'utf8')).toMatch(
      /^<!-- setup-ai:1password -->\n## 1Password\n/,
    );
  });

  it('uses an absolute path in the global config dir', () => {
    const target = resolveTarget('global', root, { CLAUDE_CONFIG_DIR: join(root, 'cfg') });

    expect(installer.plan(item, target)).toEqual([
      { type: 'write-file', path: join(root, 'cfg/hooks/protect-secrets.js') },
      { type: 'write-file', path: join(root, 'cfg/rules/comments.md') },
      {
        type: 'compose-claude-md',
        path: join(root, 'cfg/CLAUDE.md'),
        sections: ['1password'],
      },
      {
        type: 'merge-settings',
        path: join(root, 'cfg/settings.json'),
        entries: ['PreToolUse(Read) → hooks/protect-secrets.js'],
      },
    ]);
  });

  it('only leaves test rules to the plugin after a confirmed installation', async () => {
    const testsRule = {
      ...item,
      files: ['rules/tests.md'],
      coveredByPlugin: [{ file: 'rules/tests.md', plugin: 'test-writing' }],
    };
    const paths = (target: Target) =>
      installer
        .plan(testsRule, target)
        .flatMap((change) => ('path' in change ? [change.path] : []));

    const claude = paths(resolveTarget('global', root, { CLAUDE_CONFIG_DIR: join(root, 'cfg') }));
    const codex = paths({
      ...agentTarget('codex', join(root, 'codex')),
      agentsDir: join(root, 'agents'),
    });

    const fallback = join(root, 'cfg/rules/tests.md');
    expect(claude).toContain(fallback);
    expect(codex).toContain(join(root, 'agents/rules/tests.md'));
    const target = resolveTarget('global', root, { CLAUDE_CONFIG_DIR: join(root, 'cfg') });
    await installer.install(testsRule, target, {
      log,
      successfulPlugins: new Set(['test-writing']),
    });
    expect(existsSync(fallback)).toBe(false);
    await installer.install(testsRule, target, { log });
    expect(existsSync(fallback)).toBe(true);
  });

  it('writes and selects a project output style while preserving other settings', async () => {
    const style = ITEMS.find((item) => item.id === 'attention-kind' && item.kind === 'files');
    if (style?.kind !== 'files') throw new Error('Missing output style');
    const target = resolveTarget('project', root);
    await mkdir(target.dir);
    const settings = join(target.dir, 'settings.json');
    await writeFile(settings, '{"model":"keep-me"}');
    const backups = new Set<string>();
    const ctx = { log, backups };
    await installer.install(style, target, ctx);
    expect(JSON.parse(await readFile(settings, 'utf8'))).toEqual({
      model: 'keep-me',
      outputStyle: 'Attention-kind',
    });
    expect(await readFile(join(target.dir, 'output-styles/attention-kind.md'), 'utf8')).toContain(
      'name: Attention-kind',
    );
    const before = await readFile(settings, 'utf8');
    await installer.install(style, target, ctx);
    expect(await readFile(settings, 'utf8')).toBe(before);
  });

  it('adds a fragment given by absolute path as its own section', async () => {
    const target = resolveTarget('project', root);
    const personal = join(root, 'personal.md');
    await writeFile(personal, '## About me\n\n- backend dev\n');

    await installer.install({ ...item, claudeMd: [personal] }, target, { log });

    expect(await readFile(join(root, '.claude/CLAUDE.md'), 'utf8')).toContain(
      '<!-- setup-ai:personal -->\n## About me\n\n- backend dev\n<!-- /setup-ai:personal -->',
    );
  });

  it('changes nothing on a second run', async () => {
    const target = resolveTarget('project', root);
    await installer.install(item, target, { log });
    const lines: string[] = [];

    await installer.install(item, target, { log: (line) => lines.push(line) });

    expect(lines.every((line) => line.startsWith('unchanged:'))).toBe(true);
  });

  it('gives Codex its rules in AGENTS.md and the hooks in hooks.json, without Claude-only files', async () => {
    const target = {
      ...agentTarget('codex', join(root, 'codex')),
      agentsDir: join(root, 'agents'),
    };
    const lines: string[] = [];

    await installer.install(item, target, { log: (line) => lines.push(line) });

    expect(existsSync(join(root, 'codex/rules/comments.md'))).toBe(false);
    expect(existsSync(join(root, 'agents/rules/comments.md'))).toBe(true);
    const agentsMd = await readFile(join(root, 'codex/AGENTS.md'), 'utf8');
    expect(agentsMd).toMatch(/## 1Password/);
    expect(agentsMd).toContain(
      `- \`${join(root, 'agents/rules/comments.md')}\` — Read before you write or change a code comment`,
    );
    const hooks = JSON.parse(await readFile(join(root, 'codex/hooks.json'), 'utf8'));
    expect(hooks.hooks.PreToolUse[0].hooks[0].command).toBe(
      `node "${join(root, 'codex/hooks/protect-secrets.js')}"`,
    );
    expect(lines).toContain('Codex runs new or changed hooks only after you trust them in /hooks');
  });

  it('retains the full Codex index and user text when installing a subset', async () => {
    const target = {
      ...agentTarget('codex', join(root, 'codex')),
      agentsDir: join(root, 'agents'),
    };
    const full = ITEMS.find(
      (entry): entry is FilesItem => entry.id === 'engineering-rules' && entry.kind === 'files',
    );
    if (!full) throw new Error('Missing engineering rules');
    const tests = ITEMS.find((entry) => entry.id === 'tests');
    if (tests?.kind !== 'files') throw new Error('Missing test rules');
    await installer.install(full, target, { log });
    await installer.install(tests, target, { log });
    const path = join(target.dir, 'AGENTS.md');
    const original = await readFile(path, 'utf8');
    const testsPointer = `- \`${join(target.agentsDir, 'rules', 'tests.md')}\``;
    const commentsPointer = `- \`${join(target.agentsDir, 'rules', 'comments.md')}\``;
    const currentTests = original.split('\n').find((line) => line.startsWith(testsPointer));
    if (!currentTests) throw new Error('Missing tests pointer');
    const savedComments = `${commentsPointer} — previously installed comments`;
    const stale = original
      .split('\n')
      .map((line) => {
        if (line === currentTests) return `${testsPointer} — old tests description`;
        return line.startsWith(commentsPointer) ? savedComments : line;
      })
      .join('\n');
    await writeFile(path, `User introduction\n\n${stale}\nUser conclusion\n`);

    await installer.install(tests, target, { log });

    const result = await readFile(path, 'utf8');
    expect(result.startsWith('User introduction\n')).toBe(true);
    expect(result.endsWith('User conclusion\n')).toBe(true);
    expect(result.match(/<!-- setup-ai:engineering-rules-index -->/g)).toHaveLength(1);
    expect(result).toContain(currentTests);
    expect(result).not.toContain('old tests description');
    expect(result).toContain(savedComments);
    for (const rule of ['comments.md', 'engineering-rules.md', 'tests.md']) {
      expect(result).toContain(`\`${join(root, 'agents/rules', rule)}\``);
    }
  });

  it('accumulates selected Codex pointers in catalog order without indexing other files', async () => {
    const target = {
      ...agentTarget('codex', join(root, 'codex')),
      agentsDir: join(root, 'agents'),
    };
    const full = ITEMS.find(
      (entry): entry is FilesItem => entry.id === 'engineering-rules' && entry.kind === 'files',
    );
    if (!full) throw new Error('Missing engineering rules');
    const comments = { ...full, files: ['rules/comments.md'], claudeMd: [] };
    const tests = { ...full, files: ['rules/tests.md'], claudeMd: [] };
    await installer.install(
      { ...full, files: ['rules/engineering-rules.md'], claudeMd: [] },
      { ...agentTarget('omp', join(root, 'omp')), agentsDir: target.agentsDir },
      { log },
    );
    await installer.install(tests, target, { log });
    await installer.install(comments, target, { log });
    const path = join(target.dir, 'AGENTS.md');
    const once = await readFile(path, 'utf8');
    await installer.install(tests, target, { log });

    expect(await readFile(path, 'utf8')).toBe(once);
    const commentsPath = `\`${join(target.agentsDir, 'rules', 'comments.md')}\``;
    const testsPath = `\`${join(target.agentsDir, 'rules', 'tests.md')}\``;
    expect(once.split(commentsPath)).toHaveLength(2);
    expect(once.split(testsPath)).toHaveLength(2);
    expect(once).not.toContain(`\`${join(target.agentsDir, 'rules', 'engineering-rules.md')}\``);
    expect(once.indexOf(commentsPath)).toBeLessThan(once.indexOf(testsPath));
  });

  it('gives oh-my-pi the hook adapter, its list of Claude hooks and the rules it loads itself', () => {
    const target = { ...agentTarget('omp', join(root, 'omp')), agentsDir: join(root, 'agents') };

    const changes = installer.plan(item, target);

    expect(changes.map((change) => ('path' in change ? change.path : change.type))).toEqual([
      join(root, 'omp/hooks/protect-secrets.js'),
      join(root, 'agents/rules/comments.md'),
      join(root, 'omp/hooks/pre/claude-hooks.ts'),
      join(root, 'omp/AGENTS.md'),
      join(root, 'omp/claude-hooks.json'),
    ]);
    expect(changes).toContainEqual(
      expect.objectContaining({ type: 'compose-claude-md', sections: ['1password'] }),
    );
  });

  it('composes shared project instructions once and indexes project-local rules', async () => {
    const target = {
      ...resolveTarget('project', root),
      projectDocument: { path: join(root, 'AGENTS.md'), shared: true, nativeClaude: false },
    };
    const backups = new Set<string>();
    const changes = installer.plan(item, target);
    expect(changes).toContainEqual({
      type: 'write-file',
      path: join(root, '.agents/rules/comments.md'),
    });
    expect(changes).toContainEqual({
      type: 'compose-claude-md',
      path: join(root, 'AGENTS.md'),
      sections: ['1password', 'engineering-rules-index'],
    });
    await installer.install(item, target, { log, backups });
    expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toContain(
      '`.agents/rules/comments.md`',
    );
    expect(await readFile(join(root, '.agents/rules/comments.md'), 'utf8')).toContain(
      'description:',
    );
    expect(existsSync(join(root, '.claude'))).toBe(false);
  });

  it('also copies native Claude rules when the shared project has Claude', async () => {
    const target = {
      ...resolveTarget('project', root),
      projectDocument: { path: join(root, 'AGENTS.md'), shared: true, nativeClaude: true },
    };
    await installer.install(item, target, { log });
    expect(existsSync(join(root, '.claude/rules/comments.md'))).toBe(true);
    expect(existsSync(join(root, '.agents/rules/comments.md'))).toBe(true);
  });

  it("writes a project item's settings to the project settings.json", async () => {
    const target = resolveTarget('project', root);

    await installer.install(projectItemWithSettings, target, { log });

    const settings = JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8'));
    expect(settings.plansDirectory).toBe('.ai/plans');
  });

  it('backs up a file with other content before replacing it', async () => {
    const target = resolveTarget('project', root);
    await installer.install(item, target, { log });
    const rule = join(root, '.claude/rules/comments.md');
    await writeFile(rule, 'my own rule\n');

    await installer.install(item, target, { log });

    expect(await readFile(rule + BACKUP_SUFFIX, 'utf8')).toBe('my own rule\n');
    expect(await readFile(rule, 'utf8')).not.toBe('my own rule\n');
  });
});
