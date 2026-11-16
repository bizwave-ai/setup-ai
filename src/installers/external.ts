import type { Command, InstallerItem } from '../catalog/types.ts';
import { capture, exec } from '../exec.ts';
import type { Target } from '../target.ts';
import type { Change, InstallContext, Installer } from './types.ts';

async function succeeds(command: Command, cwd: string): Promise<boolean> {
  try {
    await capture(command, cwd);
    return true;
  } catch {
    return false;
  }
}

export class ExternalInstaller implements Installer<InstallerItem> {
  plan(item: InstallerItem): Change[] {
    return [{ type: 'run', ...item.install }];
  }

  async install(
    item: InstallerItem,
    target: Target,
    { log, signal }: InstallContext,
  ): Promise<void> {
    try {
      log(`found ${(await capture(item.detect)).trim()}`);
    } catch {
      throw new Error(`${item.detect.cmd} is not on PATH; install it first, then run again`);
    }
    const cwd = target.projectDir;
    if (item.installed && (await succeeds(item.installed, cwd))) {
      log(`${item.label} is already set up`);
      return;
    }
    await exec(item.install, { cwd, signal, onLine: log });
  }
}
