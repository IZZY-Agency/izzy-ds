// The steps by which the contract test on a device shows that lost files are copied again (issue #258). Apart, so that they
// can be tried without a device on what Gradle's copy may lose by itself in the real run (lost-copies.test.ts).
import { globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { COPY_AGAIN, type EmulatorRun } from '../../src/adapters/android/copy-again.js';
import type { EmulatorRead } from '../../src/adapters/android/emulator.js';

/** One adb call of chooseEmulator, which makes two: asked for by the contract test, less than the stage gives it. */
export const CHOOSE_MS = 15_000;
/** The most one collecting of the run's files takes: the device is chosen, and what is lost copied again. */
export const COLLECT_MS = 2 * CHOOSE_MS + COPY_AGAIN.totalMs;
/** The most copiesLostFilesAgain takes: it collects twice, and compares some hundred files each time. */
export const LOST_COPIES_MS = 2 * COLLECT_MS + 30_000;

export interface LostCopies {
  root: string;
  connected: string; // repo-relative: the folder of Gradle's copy that holds one folder for each device
  run: string;
  read: EmulatorRead; // the run as it was read, whole: Gradle's copy, or the second one where Gradle's own lost files
  collect: () => Promise<EmulatorRun>;
}

/**
 * Takes files of Gradle's copy of the run away and collects it again: a block of names, as the real loss was, and one cut
 * short; then everything. Each case starts from a whole copy, laid out from the bytes of the run as it was read: Gradle's
 * own may have lost any part of it, the device's folder too. Every file that comes back must be equal byte for byte.
 * Gives what was said of the first case.
 */
export async function copiesLostFilesAgain({ root, connected, run, read, collect }: LostCopies): Promise<string> {
  const jsonIn = (folder: string) => globSync('**/*.json', { cwd: path.join(root, folder) }).sort();
  const names = jsonIn(read.folder!);
  const whole = new Map(names.map((name) => [name, readFileSync(path.join(root, read.folder!, name))]));
  const planned = read.planned!.size;
  expect(names).toHaveLength(planned + 1); // the plan, and a result for each unit
  const equal = (folder: string) => {
    expect(jsonIn(folder)).toEqual(names);
    for (const [name, bytes] of whole) expect(readFileSync(path.join(root, folder, name)).equals(bytes), name).toBe(true);
  };

  // this run's own folder: its id is of this run alone
  const gradles = globSync(`${connected}/*/izzy-ds/${run}`, { cwd: root })[0] ?? `${connected}/device/izzy-ds/${run}`;
  const host = path.join(root, gradles);
  const layWhole = () => {
    rmSync(host, { recursive: true, force: true });
    for (const [name, bytes] of whole) {
      mkdirSync(path.dirname(path.join(host, name)), { recursive: true });
      writeFileSync(path.join(host, name), bytes);
    }
    equal(gradles);
  };
  const collected = async (): Promise<string | null> => {
    const got = await collect();
    expect(got).toMatchObject({ noPlan: null, summary: null });
    expect(got.lost.size).toBe(0);
    expect(got.read.folder).toContain('/from-device-');
    equal(got.read.folder!);
    return got.note;
  };

  layWhole();
  const results = names.filter((name) => name.startsWith('results'));
  const block = results.slice(8, 82);
  for (const name of block) rmSync(path.join(host, name));
  writeFileSync(path.join(host, results[0]!), whole.get(results[0]!)!.subarray(0, 1_000));
  const note = await collected();
  expect(note).toContain(`lost ${block.length + 1} of ${planned} results`);

  layWhole();
  rmSync(host, { recursive: true });
  expect(await collected()).toContain("lost the run's plan");
  return note!;
}
