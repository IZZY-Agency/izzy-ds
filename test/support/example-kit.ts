// The switch that writes the kit's files of the Compose example again (izzy-android-install.test.ts and
// izzy-android-kit-sync.test.ts): a developer's command, after a change of the kit or of the installer.
import { isCI } from '../../src/core/env.js';

/** Whether the run was asked to write the files. In CI that is refused: a stale file would be written, then compared with itself. */
export function updatesExampleKit(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.UPDATE_EXAMPLE_KIT !== '1') return false;
  if (isCI(env) || isCI({ CI: env.GITHUB_ACTIONS })) throw new Error('UPDATE_EXAMPLE_KIT=1 writes the example again and is refused in CI, where the test compares the committed files');
  return true;
}
