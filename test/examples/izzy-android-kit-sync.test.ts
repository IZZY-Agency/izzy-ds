// The IZZY example's installed copy of the Android kit (Plan 6 Task 18): examples/izzy/.izzy-ds/android/ holds exactly
// the kit `create` steps of the Android install, run on the example with the kit's source (native/android/kit).
// Sync the kit copy: UPDATE_EXAMPLE_KIT=1 npx vitest run test/examples/izzy-android-kit-sync.test.ts
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { androidInstallSteps } from '../../src/adapters/android/install.js';
import { loadConfig } from '../../src/core/config.js';
import { packageRoot } from '../../src/core/package-root.js';
import { writeFileSafe } from '../../src/core/safe-fs.js';
import type { PlanStep } from '../../src/core/seams.js';
import { updatesExampleKit } from '../support/example-kit.js';

const EXAMPLE = path.join(packageRoot(), 'examples/izzy');
const KIT_DIR = path.join(packageRoot(), 'native/android/kit');
const KIT_COPY = '.izzy-ds/android';

type Create = Extract<PlanStep, { kind: 'create' }>;

async function kitCreates(): Promise<Create[]> {
  const config = await loadConfig(EXAMPLE);
  const steps = await androidInstallSteps({ root: EXAMPLE, config, mode: 'init', packageManager: 'npm', plannedFiles: new Map() }, KIT_DIR);
  return steps.filter((s): s is Create => s.kind === 'create' && s.path.startsWith(`${KIT_COPY}/`));
}

function onDisk(dir: string, rel = ''): string[] {
  return readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const r = rel === '' ? e.name : `${rel}/${e.name}`;
    return e.isDirectory() ? onDisk(dir, r) : [r];
  });
}

describe('examples/izzy/.izzy-ds/android', () => {
  it.runIf(process.env.UPDATE_EXAMPLE_KIT === '1')('is written again, on a developer\'s command only', async () => {
    if (!updatesExampleKit()) return;
    for (const c of await kitCreates()) await writeFileSafe(EXAMPLE, c.path, c.contents);
  });

  it('equals the kit create steps of the Android install', async () => {
    const creates = await kitCreates();
    expect(creates.length).toBeGreaterThan(0);
    const copy = path.join(EXAMPLE, KIT_COPY);
    // Gradle's own output in the included build (ignored by the example's .gitignore) is not part of the copy.
    const ignored = /^(build|\.gradle|\.kotlin)\//;
    expect(onDisk(copy).filter((p) => !ignored.test(p)).sort()).toStrictEqual(creates.map((c) => c.path.slice(KIT_COPY.length + 1)).sort());
    for (const c of creates) expect(readFileSync(path.join(EXAMPLE, c.path), 'utf8'), c.path).toBe(c.contents);
  });
});
