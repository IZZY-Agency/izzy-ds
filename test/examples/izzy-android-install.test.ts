// The Compose example is what the Android installer leaves (Plan 6 Task 26), as ios-example.e2e.test.ts holds the SwiftUI
// one. The test makes the installer's plan for examples/izzy, with the kit's source, and compares it with what is there:
// each file the plan would create, the config it derives, and which kinds of step are left. It applies nothing and does
// not run the step that fetches the tools. No Gradle and no emulator: planning reads files only, so every CI job runs
// this. That the kit's copy has no file beside the kit's is izzy-android-kit-sync.test.ts.
// Write the installer's files again (the workflow, the kit): UPDATE_EXAMPLE_KIT=1 npx vitest run test/examples/izzy-android
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { androidInstallSteps } from '../../src/adapters/android/install.js';
import { ANDROID_WORKFLOW_PATH } from '../../src/adapters/android/workflow.js';
import { loadConfig } from '../../src/core/config.js';
import { expandRepoGlobs } from '../../src/core/glob.js';
import { packageRoot } from '../../src/core/package-root.js';
import { writeFileSafe } from '../../src/core/safe-fs.js';
import type { PlanStep } from '../../src/core/seams.js';
import { findBlock } from '../../src/lifecycle/plan/blocks.js';
import { updatesExampleKit } from '../support/example-kit.js';

const EXAMPLE = path.join(packageRoot(), 'examples/izzy');
const KIT_DIR = path.join(packageRoot(), 'native/android/kit');
const disk = (rel: string): string => readFileSync(path.join(EXAMPLE, rel), 'utf8');

type Config = Awaited<ReturnType<typeof loadConfig>>;
type Android = NonNullable<Config['platforms']['android']>;
const stepsOn = (config: Config): Promise<PlanStep[]> => androidInstallSteps({ root: EXAMPLE, config, mode: 'init', packageManager: 'npm', plannedFiles: new Map() }, KIT_DIR);
const patchOf = (steps: PlanStep[]) => {
  const patches = steps.filter((s) => s.kind === 'set-platform-config');
  expect(patches).toHaveLength(1);
  return patches[0]!;
};

describe('the Compose example, against the Android install steps', () => {
  it.runIf(process.env.UPDATE_EXAMPLE_KIT === '1')('is written again, on a developer\'s command only', async () => {
    if (!updatesExampleKit()) return;
    for (const s of await stepsOn(await loadConfig(EXAMPLE))) if (s.kind === 'create' && s.owner === 'kit') await writeFileSafe(EXAMPLE, s.path, s.contents);
  });

  it('holds every file the installer writes, and nothing is left to edit', async () => {
    const steps = await stepsOn(await loadConfig(EXAMPLE));
    // the settings file, the module's build file and the debug manifest have their edits
    expect(steps.filter((s) => s.kind === 'integrate')).toEqual([]);
    const creates = steps.filter((s) => s.kind === 'create');
    // a file of the project's own is planned only where it is not there yet: the gallery object
    expect(creates.filter((s) => s.owner !== 'kit').map((s) => s.path)).toEqual([]);
    expect(creates.map((s) => s.path)).toContain(ANDROID_WORKFLOW_PATH);
    for (const s of creates) expect(disk(s.path), s.path).toBe(s.contents);
    // what is left changes no file: the config, compared below, and the fetch of the tools
    expect(steps.filter((s) => s.kind !== 'create').map((s) => s.kind)).toEqual(['set-platform-config', 'run']);
    expect(findBlock(disk('.gitignore'), '.gitignore', 'izzy-ds-android')).not.toBeNull();
  });

  it('holds the config the installer derives for it, from a config that has none', async () => {
    const config = await loadConfig(EXAMPLE);
    const android = config.platforms.android!;
    const blank: Android = { ...android, source: [], generated: [], components: [], galleries: [], translations: [], options: {} };
    const { patch, next } = patchOf(await stepsOn({ ...config, platforms: { ...config.platforms, android: blank } }));
    const { source, generated, components, galleries, translations } = android;
    expect({ source, generated, components, galleries, translations }).toEqual({
      source: patch.source, generated: patch.generated, components: patch.components, galleries: patch.galleries, translations: patch.translations,
    });
    // the optional Compose lints are the example's own choice; the installer never sets them
    expect(android.options).toEqual({ ...(patch.options as object), composeLints: true });
    expect(next).toBeUndefined();
    // and a second run on it adds nothing
    expect(patchOf(await stepsOn(config)).patch).toEqual({ source, generated, components, galleries, translations, options: android.options });
  });

  it('the derived globs take in the components and the previews, and no other file', async () => {
    const { patch } = patchOf(await stepsOn(await loadConfig(EXAMPLE)));
    const names = async (globs: string[]) => (await expandRepoGlobs(EXAMPLE, globs)).map((f) => path.posix.basename(f)).sort();
    expect(await names(patch.components!)).toEqual(['DsButton.kt', 'DsCard.kt', 'DsEmptyState.kt', 'DsTextField.kt', 'DsTopBar.kt']);
    expect(await names([patch.galleries![0]!.replace('<component>', '*')])).toEqual([
      'ButtonPreviews.kt', 'CardPreviews.kt', 'EmptyStatePreviews.kt', 'NavigationPreviews.kt', 'ServicesListPreviews.kt', 'TextFieldPreviews.kt',
    ]);
  });
});
