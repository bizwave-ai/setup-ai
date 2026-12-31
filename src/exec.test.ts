import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { capture, exec } from './exec.ts';

it.skipIf(process.platform === 'win32').each([
  ['capture', capture],
  ['exec', exec],
] as const)('cancels the %s process group including grandchildren', async (_, run) => {
  const dir = await mkdtemp(join(tmpdir(), 'setup-ai-abort-'));
  const signal = new AbortController();
  try {
    const child = run(
      {
        cmd: '/bin/sh',
        args: ['-c', '(sleep 0.4; echo continued > late) & echo ready > ready; wait'],
      },
      { signal: signal.signal, cwd: dir },
    );
    for (let i = 0; i < 100 && !existsSync(join(dir, 'ready')); i++) await delay(10);
    signal.abort();
    await expect(child).rejects.toMatchObject({ name: 'AbortError' });
    expect(existsSync(join(dir, 'ready'))).toBe(true);
    await delay(500);
    expect(existsSync(join(dir, 'late'))).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === 'win32')(
  'kills a descendant that ignores SIGTERM and holds no pipes',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'setup-ai-abort-'));
    const controller = new AbortController();
    const survivor = "trap '' TERM; echo ready > ready; sleep 1; sleep 1; echo continued > late";
    try {
      const child = exec(
        { cmd: '/bin/sh', args: ['-c', `(${survivor}) >/dev/null 2>&1 & wait`] },
        { signal: controller.signal, cwd: dir },
      );
      for (let i = 0; i < 100 && !existsSync(join(dir, 'ready')); i++) await delay(10);
      controller.abort();
      await expect(child).rejects.toMatchObject({ name: 'AbortError' });
      await delay(2200);
      expect(existsSync(join(dir, 'late'))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === 'win32')(
  'bounds cancellation when a CLI ignores SIGTERM',
  async () => {
    const controller = new AbortController();
    const child = exec(
      {
        cmd: process.execPath,
        args: ['-e', "process.on('SIGTERM',()=>{}); console.log('ready'); setTimeout(()=>{},3000)"],
      },
      { signal: controller.signal, onLine: () => controller.abort() },
    );
    const start = Date.now();
    await expect(child).rejects.toMatchObject({ name: 'AbortError' });
    expect(Date.now() - start).toBeLessThan(2200);
  },
);
