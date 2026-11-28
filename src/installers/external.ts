import type { InstallerItem } from '../catalog/types.ts';
import { capture, exec } from '../exec.ts';
import type { Target } from '../target.ts';
import type { Change, InstallContext, Installer } from './types.ts';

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
      log(`found ${(await capture(item.detect)).trim()}, skipping install`);
      return;
    } catch {}
    await exec(item.install, { cwd: target.projectDir, signal, onLine: log });
  }
}
