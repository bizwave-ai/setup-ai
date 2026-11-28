import type { InstallerItem } from '../catalog/types.ts';
import { capture, exec } from '../exec.ts';
import type { Target } from '../target.ts';
import type { Change, InstallContext, Installer } from './types.ts';

export class ExternalInstaller implements Installer<InstallerItem> {
  plan(item: InstallerItem): Change[] {
    return [item.install, ...(item.postInstall ?? [])].map((command) => ({
      type: 'run',
      ...command,
    }));
  }

  async install(
    item: InstallerItem,
    target: Target,
    { log, signal }: InstallContext,
  ): Promise<void> {
    let found: string | undefined;
    try {
      found = (await capture(item.detect)).trim();
    } catch {}
    if (found === undefined) {
      await exec(item.install, { cwd: target.projectDir, signal, onLine: log });
    } else {
      log(`found ${found}, skipping install`);
    }
    for (const command of item.postInstall ?? []) {
      await exec(command, { cwd: target.projectDir, signal, onLine: log });
    }
  }
}
