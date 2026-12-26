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
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { mkdirSafe } from '../../core/safe-fs.js';
import { ADDITIONAL_OUTPUT, adbCommand, collectEmulatorResults, type EmulatorRead } from './emulator.js';
import type { ProcessResult, Runner } from './exec.js';
import { BUDGET_NOTE, ReadBudget, readRunFolder, resultFile, screenshotFile } from './render-results.js';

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

/** `valid`: believed; `refused`: a file is there that is not (cut short, of another run); `missing`: none is there. */
type State = 'valid' | 'refused' | 'missing';

/**
 * What a copy has of the planned items: the plan, each planned result (by unitKey) and each picture a result names (by the
 * unitKey of that result). Any other file is no planned item: the reader says of it what it says, for the copy that is
 * judged, and it neither starts a second copy nor counts for one.
 */
interface Items {
  plan: State;
  results: Map<string, State>;
  pictures: Map<string, State>;
}

const ownFile = (key: string) => resultFile(...(JSON.parse(key) as [string, string, string]));
const isThere = async (root: string, rel: string) => (await lstat(path.join(root, rel)).catch(() => null))?.isFile() ?? false;

/** `planned`: the units to look for, those of `read`'s own plan among them; `pictures`: the picture each result names, by unitKey. */
async function itemsOf(root: string, read: EmulatorRead, planned: ReadonlySet<string>, pictures: ReadonlyMap<string, string>): Promise<Items> {
  // the reader's words on a file begin with its path in the run's folder
  const about = (file: string, texts: readonly string[] = []) => texts.some((t) => t.startsWith(`${file}: `));
  const refusedPlan = read.problems.some((t) => /^planned-[^/]*\.json: /.test(t));
  const wholePlan = read.planned !== null && [...planned].every((key) => read.planned!.has(key));
  const out: Items = { plan: wholePlan && !refusedPlan ? 'valid' : read.planned !== null || refusedPlan ? 'refused' : 'missing', results: new Map(), pictures: new Map() };
  for (const key of planned) {
    let state: State = 'valid';
    if (!read.results.has(key)) {
      const file = ownFile(key);
      const others = read.unitProblems.get(key);
      if (read.folder === null || !(await isThere(root, `${read.folder}/${file}`))) state = 'missing';
      // the unit is refused for a stray file that names it, and nothing is said of its own: that one was read and is good
      else if (others === undefined || others.includes(BUDGET_NOTE) || about(file, others) || about(file, read.problems)) state = 'refused';
    }
    out.results.set(key, state);
  }
  const look = new ReadBudget(); // a look at what is there: the check itself reads them with the run's budget
  for (const [key, picture] of pictures) {
    out.pictures.set(key, read.folder !== null && (await screenshotFile(root, read.folder, picture, look)).ok ? 'valid' : 'missing');
  }
  return out;
}

const picturesOf = (...reads: EmulatorRead[]) =>
  new Map(reads.flatMap((read) => [...read.results].flatMap(([key, r]) => (r.screenshot === null ? [] : [[key, r.screenshot.path] as const]))));
const notValid = (of: Map<string, State>) => [...of].filter(([, state]) => state !== 'valid').map(([key]) => key);
const isWhole = (items: Items) => items.plan === 'valid' && notValid(items.results).length === 0 && notValid(items.pictures).length === 0;

/** What `one` holds valid and `other` does not. */
interface Lead {
  plan: boolean;
  results: string[];
  pictures: string[];
}
const leadOf = (one: Items, other: Items): Lead => ({
  plan: one.plan === 'valid' && other.plan !== 'valid',
  results: notValid(other.results).filter((key) => one.results.get(key) === 'valid'),
  pictures: notValid(other.pictures).filter((key) => one.pictures.get(key) === 'valid'),
});
const nothing = (lead: Lead) => !lead.plan && lead.results.length === 0 && lead.pictures.length === 0;
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
/** "the plan, 4 results and 1 picture" */
const inWords = (lead: Lead): string => {
  const parts = [lead.plan ? 'the plan' : '', lead.results.length > 0 ? count(lead.results.length, 'result') : '', lead.pictures.length > 0 ? count(lead.pictures.length, 'picture') : ''].filter(Boolean);
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
};

const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;
/** The last lines of what adb said, or how it ended. */
const adbSaid = (r: ProcessResult, limitMs: number) =>
  r.timedOut ? `adb did not end within ${seconds(limitMs)}` : (r.stderr.trim() || r.stdout.trim()).split(/\r?\n/).slice(-3).join('\n') || `adb exited with ${r.code ?? 'no code'}`;

/** A copy that is judged instead of Gradle's: what it brought back, and the units it has no whole answer for either. */
interface Taken {
  read: EmulatorRead;
  budget: ReadBudget;
  back: Lead;
  lacks: string[];
}
/** What a copy that was pulled is good for: it is taken, or why not, and what it says of what the device holds. */
type Judged = { taken: Taken } | { why: string; holds: (key: string) => boolean };
type Second =
  | { kind: 'copied'; taken: Taken; tries: number }
  | { kind: 'absent' } // the device answered: it holds no folder of this run
  | { kind: 'failed'; why: string; holds: ((key: string) => boolean) | null }; // whether the device holds the unit's result; null: it could not be asked

/**
 * Copies the run's whole folder from the device into a fresh folder below `into`, until `judge` takes a copy or the
 * tries end; every wait and try within `limits`.
 */
async function pullAgain(device: DeviceAccess, place: EmulatorRunPlace, limits: CopyLimits, judge: (folder: string) => Promise<Judged>): Promise<Second> {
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
  let holds: ((key: string) => boolean) | null = null;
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
    const tries = `${tried} ${tried === 1 ? 'try' : 'tries'}, the last: `;
    if (pulled.code === 0) {
      const got = await judge(`${fresh}/${runId}`);
      if ('taken' in got) return { kind: 'copied', taken: got.taken, tries: tried };
      why = `${tries}${got.why}`;
      holds = got.holds;
      continue; // the device may have dropped and come back in the middle of it: the next copy may hold more
    }
    why = `${tries}${pulled.said}`;
    // the device's own answer, in words of ours: an adb that could not reach it also exits with 1
    const looked = left() === 0 ? null : await adb(['shell', `if [ -d ${remote} ]; then ls ${remote} ${remote}/results; echo izzy-ds:held; else echo izzy-ds:absent; fi`], limits.listMs);
    const lines = looked?.code === 0 ? looked.stdout.split(/\r?\n/).map((l) => l.trim()) : [];
    if (lines.includes('izzy-ds:absent')) return { kind: 'absent' };
    holds = lines.includes('izzy-ds:held') ? (key) => lines.includes(path.posix.basename(ownFile(key))) : null;
  }
  return { kind: 'failed', why, holds };
}

/**
 * The emulator run's files, whole when they can be had. Gradle's copy is read first; when a planned item (Items) is missing
 * in it or not believed (one that was cut short is not valid JSON), the run's folder is copied again from the device.
 *
 * That copy is judged, alone, when it holds every planned item that Gradle's holds, and more. If not, it is copied once
 * more; after the last try Gradle's copy is judged as it is. Nothing is asked of the device for a whole copy, nor where a
 * second one would change nothing: results of an older kit, a read its budget stopped, two device folders that hold the run.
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
  const planned = first.planned ?? new Set<string>();
  const firstItems = await itemsOf(root, first, planned, picturesOf(first));
  if (isWhole(firstItems)) return whole;

  const second = await pullAgain(device, place, limits, async (folder) => {
    const own = new ReadBudget(budget.limits);
    const read: EmulatorRead = { ...(await readRunFolder(root, folder, runId, 'emulator', own)), folder };
    const all = new Set([...planned, ...(read.planned ?? [])]);
    const pictures = picturesOf(first, read);
    const [before, now] = [await itemsOf(root, first, all, pictures), await itemsOf(root, read, all, pictures)];
    const [gone, back] = [leadOf(before, now), leadOf(now, before)];
    if (nothing(gone) && !nothing(back)) {
      return { taken: { read, budget: own, back, lacks: [...new Set([...notValid(now.results), ...notValid(now.pictures)])] } };
    }
    const why = nothing(gone) ? `the copy from ${serial} holds no more than Gradle's` : `the copy from ${serial} lacked ${inWords(gone)} that Gradle's copy holds`;
    return { why, holds: (key) => now.results.get(key) === 'valid' && now.pictures.get(key) !== 'missing' };
  });
  const reached = `${buildDir}/${ADDITIONAL_OUTPUT}/${variant}AndroidTest/connected`;
  const updateKit = 'update the kit (izzy-ds adopt proposes it) and run the check again';
  const didNotRun = (device_: string) =>
    `the connected test did not run for this run id: Gradle succeeded, but no <device>/izzy-ds/${runId}/planned-*.json reached ${reached}, and ${device_}; ${updateKit}`;
  const again = `Run the check again; if it comes back, look at the connection to ${serial}`;

  const missing = [...new Set([...notValid(firstItems.results), ...notValid(firstItems.pictures)])];
  const noResult = `the emulator run planned it, but the device holds no result for it, or not the picture its result names (izzy-ds copied the run's whole folder from ${serial} again to be sure)`;
  if (second.kind === 'copied') {
    const { read, budget: own, back, lacks } = second.taken;
    const what = back.plan ? `lost the run's plan, and with it all ${read.planned!.size} results` : `lost ${new Set([...back.results, ...back.pictures]).size} of ${read.planned!.size} results`;
    const note = `Gradle's copy from the device ${what} of the emulator run, though Gradle succeeded; izzy-ds copied the run's folder again from ${serial}${second.tries > 1 ? ` (try ${second.tries})` : ''} and judged that copy. The connection to the emulator most likely dropped: if this comes back, look at it before it fails a run`;
    return { read, budget: own, noPlan: null, lost: new Map(lacks.map((key) => [key, noResult])), summary: null, note };
  }

  const holdsNone = `${serial} holds no folder of this run`;
  if (first.planned === null) {
    if (second.kind === 'absent') return { ...whole, noPlan: didNotRun('the device holds no folder of this run either') };
    const held = second.holds === null ? `${serial} could not be asked whether it still holds the run's folder` : `${serial} still holds the run's folder`;
    return { ...whole, noPlan: `the emulator run's results were lost in Gradle's copy from the device, or the connected test did not run for this run id: Gradle succeeded, but no <device>/izzy-ds/${runId}/planned-*.json reached ${reached}. Copying it again from ${serial} failed: ${second.why}. ${held}. ${again}` };
  }
  const { size } = first.planned;
  const n = missing.length;
  let held: string;
  if (second.kind === 'absent') held = holdsNone;
  else if (second.holds === null) held = `${serial} could not be asked whether it still holds them`;
  else {
    const { holds } = second;
    const kept = missing.filter(holds).length;
    held = `${serial} still holds ${kept} of the ${n}`;
  }
  const why = second.kind === 'absent' ? 'there is nothing to copy' : second.why;
  return {
    ...whole,
    lost: new Map(missing.map((key) => [key, second.kind === 'absent' || second.holds?.(key) === false ? noResult : `the emulator run planned it, but its result, or the picture it names, was lost in the copy from the device, not in the audit (android:rendered:emulator says how many were, and why)`])),
    summary: `Gradle's copy from the device brought ${size - n} of ${size} results of the emulator run and lost ${n}, though Gradle succeeded: the copy failed, not the audits. Copying them again from ${serial} failed: ${why}. ${held}. ${again}`,
  };
}
