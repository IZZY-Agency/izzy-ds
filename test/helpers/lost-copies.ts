// The steps by which the contract test on a device shows that lost files are copied again (issue #258). Apart, so that they
// can be tried without a device on what Gradle's copy may lose by itself in the real run (lost-copies.test.ts).
import { globSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

/** Which folder is at `rel`, by its device and inode; null for nothing. A link, or a file, is refused: it is never followed. */
function folder(root: string, rel: string): string | null {
  const st = lstatSync(path.join(root, rel), { throwIfNoEntry: false });
  if (st === undefined) return null;
  if (!st.isDirectory()) throw new Error(`${rel} is ${st.isSymbolicLink() ? 'a link' : 'no folder'}: nothing is written or removed below it`);
  return `${st.dev}:${st.ino}`;
}

/** Looks at each folder on the way to `rel`, from the root down; with `make`, makes those that are missing. */
function walked(root: string, rel: string, make = false): void {
  const parts = rel.split('/');
  for (let i = 1; i <= parts.length; i += 1) {
    const at = parts.slice(0, i).join('/');
    if (folder(root, at) !== null) continue;
    if (!make) return;
    mkdirSync(path.join(root, at));
  }
}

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

  // this run's own folder: its id is of this run alone. Gradle's copy may lack it, and the device's folder too
  walked(root, connected);
  const devices = folder(root, connected) === null ? [] : readdirSync(path.join(root, connected), { withFileTypes: true }).filter((d) => !d.isFile()).map((d) => d.name).sort();
  const device = devices.find((name) => folder(root, `${connected}/${name}`) !== null && folder(root, `${connected}/${name}/izzy-ds`) !== null && folder(root, `${connected}/${name}/izzy-ds/${run}`) !== null);
  const gradles = `${connected}/${device ?? devices[0] ?? 'device'}/izzy-ds/${run}`;
  const host = path.join(root, gradles);
  let own = folder(root, gradles); // the folder that may be removed
  const removeOwn = () => {
    walked(root, gradles);
    const now = folder(root, gradles);
    if (now !== own) throw new Error(`${gradles} is not the folder these steps made or found: it stays`);
    if (now !== null) rmSync(host, { recursive: true });
    own = null;
  };
  const layWhole = () => {
    removeOwn();
    walked(root, path.posix.dirname(gradles), true);
    mkdirSync(host);
    own = folder(root, gradles);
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
  removeOwn();
  expect(await collected()).toContain("lost the plan");
  return note!;
}
