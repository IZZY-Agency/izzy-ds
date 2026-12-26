import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { COPY_AGAIN, readEmulatorRun } from '../../../src/adapters/android/copy-again.js';
import { ADDITIONAL_OUTPUT } from '../../../src/adapters/android/emulator.js';
import type { ProcessResult, Runner } from '../../../src/adapters/android/exec.js';
import { ReadBudget } from '../../../src/adapters/android/render-results.js';
import { tempDir } from '../../helpers/temp.js';

const { reads } = vi.hoisted(() => ({ reads: [] as { folder: string; results: WeakRef<object> }[] }));
// the reader itself, with a look at what it gave that holds nothing of it
vi.mock('../../../src/adapters/android/render-results.js', async (original) => {
  const real = await original<typeof import('../../../src/adapters/android/render-results.js')>();
  return {
    ...real,
    readRunFolder: async (...args: Parameters<typeof real.readRunFolder>) => {
      const read = await real.readRunFolder(...args);
      reads.push({ folder: args[1], results: new WeakRef(read.results) });
      return read;
    },
  };
});

const REAL = path.resolve(import.meta.dirname, '../../fixtures/android/rendered/emulator-run'); // real files: see its README
const RUN = '62b1c6ed-6230-b2fe9649';
const [FIRST, SECOND] = readdirSync(path.join(REAL, 'results')).sort();

// review 2 of #259, finding 9: each try reads under a cap of its own, so a copy that is not taken must be gone before the next
it('keeps nothing of a copy that is not taken: at most two copies are held at once', async () => {
  setFlagsFromString('--expose_gc');
  const gc = runInNewContext('gc') as () => void;
  const root = tempDir('izzy-ds-memory-');
  const host = path.join(root, `app/build/${ADDITIONAL_OUTPUT}/debugAndroidTest/connected/test(AVD) - 15/izzy-ds`, RUN);
  mkdirSync(path.dirname(host), { recursive: true });
  mkdirSync(path.join(root, 'into'));
  cpSync(REAL, host, { recursive: true });
  rmSync(path.join(host, 'results', FIRST!));
  const held: number[] = []; // how many copies are there when each wait begins
  const ok: ProcessResult = { code: 0, stdout: '', stderr: '', timedOut: false, cut: [] };
  const run: Runner = async (_cmd, args) => {
    if (args[2] === 'wait-for-device') {
      await new Promise((done) => setImmediate(done));
      gc();
      held.push(reads.filter((r) => r.results.deref() !== undefined).length);
    }
    if (args[2] === 'pull') {
      cpSync(REAL, path.join(args[4]!, RUN), { recursive: true });
      rmSync(path.join(args[4]!, RUN, 'results', SECOND!)); // it lacks one that Gradle's copy holds: never taken
    }
    return ok;
  };
  const got = await readEmulatorRun({ run, env: {}, cwd: root, serial: 'emulator-5554' }, { root, buildDir: 'app/build', variant: 'debug', runId: RUN, into: 'into', intact: async () => true }, new ReadBudget(), { ...COPY_AGAIN, pauseMs: 0 });
  expect(got.summary).toMatch(/3 tries, the last: the copy from emulator-5554 lacked 1 result/);
  expect(reads).toHaveLength(4); // Gradle's copy and three more: up to four caps in time
  expect(held).toEqual([1, 1, 1]); // Gradle's alone, before each try
});
