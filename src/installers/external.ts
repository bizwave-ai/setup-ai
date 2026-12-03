import type { InstallerItem } from '../catalog/types.ts';
import { capture, type ExecOptions, exec } from '../exec.ts';
import type { Target } from '../target.ts';
import type { Change, InstallContext, Installer } from './types.ts';

export class ExternalInstaller implements Installer<InstallerItem> {
  plan(item: InstallerItem): Change[] {
    return [item.install, ...(item.postInstall ?? [])].map((command) => ({
      type: 'run',
      ...command,
    }));
  }

  protected commandOptions(target: Target): Pick<ExecOptions, 'cwd' | 'nodePath'> {
    return { cwd: target.projectDir };
  }

  async install(
    item: InstallerItem,
    target: Target,
    { log, signal }: InstallContext,
  ): Promise<void> {
    const options = { ...this.commandOptions(target), signal };
    signal?.throwIfAborted();
    let found: string | undefined;
    try {
      found = (await capture(item.detect, options)).trim();
    } catch {}
    signal?.throwIfAborted();
    if (found === undefined) {
      await exec(item.install, { ...options, onLine: log });
    } else {
      log(`found ${found}, skipping install`);
    }
    for (const command of item.postInstall ?? []) {
      signal?.throwIfAborted();
      await exec(command, { ...options, onLine: log });
    }
  }
}
