import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

it('restores terminal stream listeners after transitions, Escape and exceptions', () => {
  const script = String.raw`
    import assert from 'node:assert/strict';
    import { show } from './src/ui/screen.ts';
    import * as prompt from './src/ui/prompts.ts';
    import { record, withPlainTerminal } from './src/ui/session.ts';

    // Give the subprocess pipes terminal dimensions without leaving a mode on the Vitest runner.
    Object.defineProperties(process.stdout, {
      isTTY: { value: true }, columns: { value: 80 }, rows: { value: 24 },
    });
    let raw = false;
    Object.defineProperties(process.stdin, {
      isTTY: { value: true }, setRawMode: { value: (next) => { raw = next; } },
    });
    const counts = () => [
      process.stdin.listenerCount('data'),
      process.stdout.listenerCount('resize'),
    ];
    const initial = counts();
    const key = (bytes) => setImmediate(() => process.stdin.emit('data', Buffer.from(bytes)));
    const single = ['\r', '\x1b'].map((bytes) => () => {
      key(bytes);
      return prompt.select({ message: 'Choice', options: [{ label: 'Ok', value: 'ok' }] });
    });
    for (let i = 0; i < 21; i++) {
      assert.equal(await single[0](), 'ok');
      const spin = prompt.spinner({ message: 'Working' });
      spin.stop();
      assert.deepEqual(counts(), initial);
      assert.equal(raw, false);
    }
    await prompt.withSession(async () => {
      const current = counts();
      assert.deepEqual(current, initial.map((n) => n + 1));
      for (let i = 0; i < 21; i++) {
        assert.equal(await single[0](), 'ok');
        assert.equal(await single[1](), null);
        assert.deepEqual(counts(), current);
      }
      await assert.rejects(
        withPlainTerminal(async () => {
          assert.deepEqual(counts(), initial);
          assert.equal(raw, false);
          record('sudo output');
          throw new Error('sudo failed');
        }),
        /sudo failed/,
      );
      assert.deepEqual(counts(), current);
      assert.equal(raw, true);
      assert.equal(await single[0](), 'ok');
    });
    assert.deepEqual(counts(), initial);
    assert.equal(raw, false);
    await assert.rejects(
      prompt.withSession(() => show(() => ({ view() { throw new Error('render failed'); } }))),
      /render failed/,
    );
    assert.deepEqual(counts(), initial);
    assert.equal(raw, false);
    console.log('terminal restored');
  `;
  const result = spawnSync(
    process.execPath,
    ['--trace-warnings', '--input-type=module', '-e', script],
    {
      encoding: 'utf8',
      env: { ...process.env, TERM: 'xterm-256color' },
      timeout: 5000,
    },
  );
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('sudo output\n');
  expect(result.stdout).toContain('terminal restored');
});
