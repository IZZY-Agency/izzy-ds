// The emulator run's results on their way from the device (issue #258). The kit's test writes them to the test storage
// service's folder on the device; the Android Gradle plugin copies them to the host. Read in its source
// (com.android.tools.androidtest:android-test-engine 1.0.1, which AGP 9.4.1 runs: AndroidAdditionalTestOutputCollector):
// it lists a folder and runs one `adb pull` per file; a pull that fails is a logged warning, the next file follows, and
// the task succeeds. When the connection to the device drops for a moment, a block of files is lost and Gradle ends with 0.
//
// So a copy that is not whole is made again here, while the device is still there: the whole folder of this run, into a
// folder of its own, which is then read instead of Gradle's. The two are never mixed.
//
// Relied on, from adb's source (client/file_sync_client.cpp): `adb pull <folder> <existing folder>` puts the first inside
// the second, ends at the first file that fails, with an exit code that is not 0, and removes that file from the host.
import path from 'node:path';
import { mkdirSafe } from '../../core/safe-fs.js';
import { ADDITIONAL_OUTPUT, adbCommand, collectEmulatorResults, type EmulatorRead } from './emulator.js';
import type { ProcessResult, Runner } from './exec.js';
import { ReadBudget, readRunFolder, resultFile, screenshotFile } from './render-results.js';

/** Where androidx's test storage service writes on the device; the plugin above pulls the same folder. It empties it only before a run. */
export const DEVICE_OUTPUT = '/sdcard/googletest/test_outputfiles';

export interface CopyLimits {
  totalMs: number; // the whole recovery: every wait, try and pause
  waitMs: number; // one wait for the device to be online again
  pullMs: number; // one pull
  listMs: number; // one look at what the device holds
  pauseMs: number; // between two tries
  tries: number;
}
/**
 * The connection was gone for a second or two in the runs of #258, and one pull of their 224 results (9 MB) is a matter of
 * seconds. 3 minutes for all of it leaves room for a run many times that size, and still fits the time an Android job
 * keeps free: this repository's has 13 minutes between its slowest green run and its limit, a team's more. A device that
 * is gone for good costs one wait, a minute.
 */
export const COPY_AGAIN: CopyLimits = { totalMs: 180_000, waitMs: 60_000, pullMs: 60_000, listMs: 10_000, pauseMs: 2_000, tries: 3 };

export interface DeviceAccess {
  run: Runner;
  env: NodeJS.ProcessEnv;
  cwd: string;
  serial: string;
}

export interface EmulatorRunPlace {
  root: string;
  buildDir: string; // repo-relative, from the kit's run record
  variant: string;
  runId: string;
  into: string; // repo-relative: an existing folder of this run alone, where a second copy goes
}

export interface EmulatorRun {
  read: EmulatorRead; // the copy to judge: Gradle's, or the second one alone
  budget: ReadBudget; // the one `read` was read with: a second copy has its own, as it takes the place of the first
  /** Why no plan was read, or null when one was: the run then has no answer for any unit. */
  noPlan: string | null;
  /** For each planned unit that has no result, or not the picture its result names: why (unitKey → a sentence). */
  lost: Map<string, string>;
  /** The counts and adb's own words, when results were lost and could not be copied again. */
  summary: string | null;
  /** What to tell a person when lost results were copied again. */
  note: string | null;
}

/** The planned units `read` has no result for, or not the picture the result names; a result it refused is not one of them. */
async function lacking(root: string, read: EmulatorRead): Promise<string[]> {
  const out: string[] = [];
  const pictures = new ReadBudget(); // a look at what is there: the check itself reads them with the run's budget
  for (const key of read.planned ?? []) {
    const r = read.results.get(key);
    if (r === undefined) {
      if (!read.unitProblems.has(key)) out.push(key);
    } else if (r.screenshot !== null && !(await screenshotFile(root, read.folder!, r.screenshot.path, pictures)).ok) out.push(key);
  }
  return out;
}

const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;
/** The last lines of what adb said, or how it ended. */
const adbSaid = (r: ProcessResult, limitMs: number) =>
  r.timedOut ? `adb did not end within ${seconds(limitMs)}` : (r.stderr.trim() || r.stdout.trim()).split(/\r?\n/).slice(-3).join('\n') || `adb exited with ${r.code ?? 'no code'}`;

type Second =
  | { kind: 'copied'; folder: string; tries: number }
  | { kind: 'absent' } // the device answered: it holds no folder of this run
  | { kind: 'failed'; why: string; holds: Set<string> | null }; // null: the device could not be asked

/** Copies the run's whole folder from the device into a fresh folder below `into`; every wait and try within `limits`. */
async function pullAgain(device: DeviceAccess, place: EmulatorRunPlace, limits: CopyLimits): Promise<Second> {
  const { root, into, runId } = place;
  const { serial } = device;
  const deadline = Date.now() + limits.totalMs;
  const left = () => Math.max(0, deadline - Date.now());
  const adb = async (args: string[], most: number) => {
    const timeoutMs = Math.min(most, left());
    const r = await device.run(adbCommand(device.env), ['-s', serial, ...args], { cwd: device.cwd, env: device.env, timeoutMs });
    return { ...r, said: adbSaid(r, timeoutMs), timeoutMs };
  };
  const remote = `${DEVICE_OUTPUT}/izzy-ds/${runId}`; // a run id holds only letters, digits and '-' (RUN_ID)
  let why = '';
  let holds: Set<string> | null = null;
  let tried = 0;
  while (tried < limits.tries) {
    if (tried > 0) await new Promise((done) => setTimeout(done, Math.min(limits.pauseMs, left())));
    if (left() === 0) {
      why = [why, `no time was left for ${tried === 0 ? 'a try' : 'another try'} (${seconds(limits.totalMs)} for all of it)`].filter(Boolean).join('; ');
      break;
    }
    const back = await adb(['wait-for-device'], limits.waitMs);
    if (back.code !== 0) {
      why = back.timedOut ? `${serial} did not come back within ${seconds(back.timeoutMs)}` : `${serial} could not be waited for: ${back.said}`;
      holds = null;
      break;
    }
    tried += 1;
    const fresh = `${into}/from-device-${tried}`;
    try {
      await mkdirSafe(root, fresh); // refused when it exists: nothing but this pull writes there
    } catch (err) {
      why = `the folder ${fresh} for the copy could not be made (${(err as Error).message})`;
      break;
    }
    const pulled = await adb(['pull', remote, path.join(root, fresh)], limits.pullMs);
    if (pulled.code === 0) return { kind: 'copied', folder: `${fresh}/${runId}`, tries: tried };
    why = `${tried} ${tried === 1 ? 'try' : 'tries'}, the last: ${pulled.said}`;
    // the device's own answer, in words of ours: an adb that could not reach it also exits with 1
    const looked = left() === 0 ? null : await adb(['shell', `if [ -d ${remote} ]; then ls ${remote} ${remote}/results; echo izzy-ds:held; else echo izzy-ds:absent; fi`], limits.listMs);
    const lines = looked?.code === 0 ? looked.stdout.split(/\r?\n/).map((l) => l.trim()) : [];
    if (lines.includes('izzy-ds:absent')) return { kind: 'absent' };
    holds = lines.includes('izzy-ds:held') ? new Set(lines) : null;
  }
  return { kind: 'failed', why, holds };
}

/**
 * The emulator run's files, whole when they can be had. Gradle's copy is read first; when the plan, a planned result or a
 * picture a result names is missing, or a file in it is not believed (one that was cut short is not valid JSON, so it
 * answers for no unit), the run's folder is copied again from the device, and that copy is read alone. Nothing is asked
 * of the device for a whole copy, nor where a second one would change nothing: results of an older kit, a read its budget
 * stopped, two device folders that hold the run.
 *
 * To be called once Gradle ended with 0: a unit whose result could not be written has failed its test by then, and Gradle.
 */
export async function readEmulatorRun(
  device: DeviceAccess,
  place: EmulatorRunPlace,
  budget: ReadBudget,
  limits: CopyLimits = COPY_AGAIN,
): Promise<EmulatorRun> {
  const { root, buildDir, variant, runId } = place;
  const { serial } = device;
  const first = await collectEmulatorResults(root, buildDir, variant, runId, budget);
  const whole: EmulatorRun = { read: first, budget, noPlan: null, lost: new Map(), summary: null, note: null };
  if (first.cut || first.olderKit || (first.folder === null && first.problems.length > 0)) return whole;
  const missing = await lacking(root, first);
  if (first.planned !== null && missing.length === 0 && first.problems.length === 0 && first.unitProblems.size === 0) return whole;

  const second = await pullAgain(device, place, limits);
  const reached = `${buildDir}/${ADDITIONAL_OUTPUT}/${variant}AndroidTest/connected`;
  const updateKit = 'update the kit (izzy-ds adopt proposes it) and run the check again';
  const didNotRun = (device_: string) =>
    `the connected test did not run for this run id: Gradle succeeded, but no <device>/izzy-ds/${runId}/planned-*.json reached ${reached}, and ${device_}; ${updateKit}`;
  const again = `Run the check again; if it comes back, look at the connection to ${serial}`;

  if (second.kind === 'copied') {
    const own = new ReadBudget(budget.limits);
    const read: EmulatorRead = { ...(await readRunFolder(root, second.folder, runId, 'emulator', own)), folder: second.folder };
    const still = await lacking(root, read);
    const lost = new Map(still.map((key) => [key, `the emulator run planned it, but the device holds no result for it, or not the picture its result names (izzy-ds copied the run's whole folder from ${serial} again to be sure)`] as const));
    if (read.planned === null) return { ...whole, read, budget: own, noPlan: didNotRun(`the run's folder on ${serial} holds none that izzy-ds can read`) };
    const stillLacks = new Set(still);
    const before = new Set(missing);
    // a result of Gradle's copy that was refused, or a file no unit could be told of, counts as lost when the device's own is good
    const back = [...read.planned].filter((key) => !stillLacks.has(key) && read.results.has(key) && (before.has(key) || !first.results.has(key))).length;
    const what = first.planned === null ? `lost the run's plan, and with it all ${read.planned.size} results` : `lost ${back} of ${read.planned.size} results`;
    const note = first.planned !== null && back === 0 ? null
      : `Gradle's copy from the device ${what} of the emulator run, though Gradle succeeded; izzy-ds copied the run's folder again from ${serial}${second.tries > 1 ? ` (try ${second.tries})` : ''} and judged that copy. The connection to the emulator most likely dropped: if this comes back, look at it before it fails a run`;
    return { read, budget: own, noPlan: null, lost, summary: null, note };
  }

  const holdsNone = `${serial} holds no folder of this run`;
  if (first.planned === null) {
    if (second.kind === 'absent') return { ...whole, noPlan: didNotRun('the device holds no folder of this run either') };
    const held = second.holds === null ? `${serial} could not be asked whether it still holds the run's folder` : `${serial} still holds the run's folder`;
    return { ...whole, noPlan: `the emulator run's results were lost in Gradle's copy from the device, or the connected test did not run for this run id: Gradle succeeded, but no <device>/izzy-ds/${runId}/planned-*.json reached ${reached}. Copying it again from ${serial} failed: ${second.why}. ${held}. ${again}` };
  }
  if (missing.length === 0) return whole; // only files that are not believed: they are reported as they are
  const { size } = first.planned;
  const n = missing.length;
  let held: string;
  if (second.kind === 'absent') held = holdsNone;
  else if (second.holds === null) held = `${serial} could not be asked whether it still holds them`;
  else {
    const { holds } = second;
    const kept = missing.filter((key) => holds.has(path.posix.basename(resultFile(...(JSON.parse(key) as [string, string, string]))))).length;
    held = `${serial} still holds ${kept} of the ${n}`;
  }
  const why = second.kind === 'absent' ? 'there is nothing to copy' : second.why;
  return {
    ...whole,
    lost: new Map(missing.map((key) => [key, `the emulator run planned it, but its result, or the picture it names, was lost in the copy from the device, not in the audit (android:rendered:emulator says how many were, and why)`])),
    summary: `Gradle's copy from the device brought ${size - n} of ${size} results of the emulator run and lost ${n}, though Gradle succeeded: the copy failed, not the audits. Copying them again from ${serial} failed: ${why}. ${held}. ${again}`,
  };
}
