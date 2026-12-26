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
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { mkdirSafe } from '../../core/safe-fs.js';
import { ADDITIONAL_OUTPUT, adbCommand, collectEmulatorResults, type EmulatorRead } from './emulator.js';
import { KEPT, type ProcessResult, type Runner } from './exec.js';
import { ReadBudget, type ReadLimits, readRunFolder, resultFile, screenshotFile, screenshotSize, type Checked } from './render-results.js';

/** Where androidx's test storage service writes on the device; the plugin above pulls the same folder. It empties it only before a run. */
export const DEVICE_OUTPUT = '/sdcard/googletest/test_outputfiles';

export interface CopyLimits {
  totalMs: number; // the whole recovery: every wait, try and pause, and the reading of what was copied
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
  intact: () => Promise<boolean>; // whether `into` is still that folder, and no link: asked right before each try writes to it
}

export interface EmulatorRun {
  read: EmulatorRead; // the copy to judge: Gradle's, or the second one alone
  budget: ReadBudget; // the one `read` was read with: a second copy has its own (CopyBudget)
  /** What was found in the pictures that were read whole already, by unitKey: the check does not read those again. */
  pictures: ReadonlyMap<string, Checked>;
  /** Why no plan was read, or null when one was: the run then has no answer for any unit. */
  noPlan: string | null;
  /** For each planned unit that has no result, or not the picture its result names: why (unitKey → a sentence). */
  lost: Map<string, string>;
  /** The counts and adb's own words, when results were lost and could not be copied again. */
  summary: string | null;
  /** What to tell a person when lost results were copied again. */
  note: string | null;
}

/** A planned result: `valid`, the reader accepted it; `refused`, its file is there and was not accepted; `missing`, it is not there. */
type State = 'valid' | 'refused' | 'missing';

/**
 * What a copy has of the planned items, by what the strict reader accepted: the plan, a result for each of its units, and the
 * picture each of those results names. Whatever else lies in a copy (a result of no planned unit, a plan of another run) is
 * what the reader says of the copy that is judged: it starts no second copy and counts for none. Only `valid` is compared;
 * `refused` and `missing` differ in the words alone.
 */
interface Items {
  plan: boolean;
  results: Map<string, State>; // by unitKey
  pictures: Map<string, number>; // its size, 0 for none: this alone starts a second copy
}

const ownFile = (key: string) => resultFile(...(JSON.parse(key) as [string, string, string]));
/** The size of a file, null where there is none; a link is none. */
async function sizeOf(root: string, rel: string): Promise<number | null> {
  const st = await lstat(path.join(root, rel)).catch(() => null);
  return st?.isFile() === true ? st.size : null;
}

async function itemsOf(root: string, read: EmulatorRead): Promise<Items> {
  const out: Items = { plan: read.planned !== null, results: new Map(), pictures: new Map() };
  for (const key of read.planned ?? []) {
    const result = read.results.get(key);
    out.results.set(key, result !== undefined ? 'valid' : (await sizeOf(root, `${read.folder}/${ownFile(key)}`)) !== null ? 'refused' : 'missing');
    if (result !== undefined && result.screenshot !== null) out.pictures.set(key, await screenshotSize(root, read.folder!, result.screenshot.path));
  }
  return out;
}

const noPicture = (items: Items) => [...items.pictures].filter(([, size]) => size === 0).map(([key]) => key);
const isWhole = (items: Items) => items.plan && [...items.results.values()].every((state) => state === 'valid') && noPicture(items).length === 0;

/** What `one` holds valid and `other` does not. A picture goes with its result; one that is shorter in `other` was cut short there. */
interface Lead {
  plan: boolean;
  results: string[];
  pictures: string[];
}
const leadOf = (one: Items, other: Items): Lead => ({
  plan: one.plan && !other.plan,
  results: [...one.results].filter(([key, state]) => state === 'valid' && other.results.get(key) !== 'valid').map(([key]) => key),
  pictures: [...one.pictures].filter(([key, size]) => other.results.get(key) === 'valid' && size > (other.pictures.get(key) ?? 0)).map(([key]) => key),
});
const nothing = (lead: Lead) => !lead.plan && lead.results.length === 0 && lead.pictures.length === 0;
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
/** "the plan, 4 results and 1 picture"; with `size`, the planned results: "4 of 224 results". */
const inWords = (lead: Lead, size?: number): string => {
  const [results, pictures] = [lead.results.length, lead.pictures.length];
  const parts = [lead.plan ? 'the plan' : '', results === 0 ? '' : size === undefined ? count(results, 'result') : `${results} of ${count(size, 'result')}`, pictures === 0 ? '' : count(pictures, 'picture')].filter(Boolean);
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
};

const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;
const SAID = 500;
/** The last lines of what a program said, never more than SAID characters. */
const lastWords = (text: string) => text.trim().split(/\r?\n/).slice(-3).join('\n').slice(-SAID);
/** What adb said and, where that is not all, how it ended. */
const adbSaid = (r: ProcessResult, limitMs: number) => {
  const words = lastWords(r.stderr.trim() === '' ? r.stdout : r.stderr);
  if (r.timedOut) return `adb did not end within ${seconds(limitMs)}${words === '' ? '' : `: ${words}`}`;
  return words === '' ? `adb exited with ${r.code ?? 'no code'}` : words;
};

/** A copy that is judged instead of Gradle's: what it brought back, and the units it has no whole answer for either. */
interface Taken {
  read: EmulatorRead;
  planned: ReadonlySet<string>; // its plan: a copy without one is never judged instead of Gradle's
  budget: ReadBudget;
  checked: ReadonlyMap<string, Checked>;
  back: Lead;
  items: Items;
}
/** What a copy that was pulled is good for: it is taken, or why not, and what it says of what the device holds. */
type Judged = { taken: Taken } | { why: string; onDevice: OnDevice };
type Second = { kind: 'copied'; taken: Taken; tries: number } | { kind: 'failed'; why: string; onDevice: OnDevice };

/** What is known of the run's folder on the device. Only its own answer makes it `absent`. */
type OnDevice =
  // the files that lie there, by their path from the run's folder, and those of them with nothing in them
  | { kind: 'held'; files: ReadonlySet<string>; empty: ReadonlySet<string> }
  | { kind: 'absent' }
  | { kind: 'unreadable'; said: string } // something is in its place, or above it, that the device's shell cannot read
  | { kind: 'unknown'; said: string }; // the device gave no answer
const PLAN_FILE = /^planned-[^/]*\.json$/;
/** The path of a picture from the run's folder, as a result names it: from there already, or whole. */
const pictureFile = (reported: string, runId: string) => path.posix.normalize(reported.split(`/izzy-ds/${runId}/`).at(-1)!);
const inWordsOf = (serial: string, on: OnDevice): string => {
  if (on.kind === 'held') return `${serial} holds the run's folder, ${[...on.files].some((f) => PLAN_FILE.test(f)) ? 'with its' : 'without a'} plan`;
  if (on.kind === 'absent') return `${serial} holds no folder of this run`;
  return on.kind === 'unreadable' ? `what ${serial} holds of the run could not be read: ${on.said}` : `what ${serial} holds of the run is not known: ${on.said}`;
};

/**
 * The line that asks the device's shell what it holds of the run. It ends with one word of ours, as an adb that could not
 * reach the device exits with 1 too. A folder is absent only where the one above it can be entered and does not have it.
 * Each file is given with its path from the run's folder (`./results/…`), so that none can be taken for the word; those with
 * nothing in them once more, after `izzy-ds:empty`.
 */
export const lookLine = (runId: string): string =>
  `d=/sdcard; for n in ${[...DEVICE_OUTPUT.split('/').slice(2), 'izzy-ds', runId].join(' ')}; do `
  + 'if [ ! -d "$d" ] || [ ! -x "$d" ]; then echo "$d cannot be entered" >&2; echo izzy-ds:unreadable; exit 0; fi; '
  + 'if [ ! -e "$d/$n" ] && [ ! -L "$d/$n" ]; then echo izzy-ds:absent; exit 0; fi; d="$d/$n"; done; '
  + 'if cd "$d" && find . -type f && echo izzy-ds:empty && find . -type f -size 0c; then echo izzy-ds:held; else echo izzy-ds:unreadable; fi';

function lookedAt(r: ProcessResult, said: string): OnDevice {
  if (r.code === 0 && r.cut.includes('stdout')) return { kind: 'unknown', said: `its list of files is longer than ${KEPT}` };
  const lines = r.code === 0 ? r.stdout.trim().split(/\r?\n/) : [];
  const names = lines.map((line) => line.replace(/^\.\//, ''));
  const split = names.indexOf('izzy-ds:empty');
  switch (lines.at(-1)) {
    case 'izzy-ds:held':
      return { kind: 'held', files: new Set(names.slice(0, split)), empty: new Set(names.slice(split + 1, -1)) };
    case 'izzy-ds:absent':
      return { kind: 'absent' };
    case 'izzy-ds:unreadable':
      return { kind: 'unreadable', said: lastWords(r.stderr) || 'its shell did not say why' };
    default:
      return { kind: 'unknown', said };
  }
}

/**
 * The time of one recovery, from the first look at what Gradle's copy lacks, by a clock that nobody sets. It is looked at right
 * before every step that takes time and before a copy is taken: none starts once it is used. An adb call gets what is left
 * as its limit, never 0. A file that is being read then is read to its end, which the read cap bounds. An adb that is ended at
 * its limit is told to end, and killed a second later if it has not; the recovery does not wait for that (exec.ts).
 */
class RecoveryTime {
  private readonly until: number;
  readonly words: string;
  constructor(totalMs: number) {
    this.until = performance.now() + totalMs;
    this.words = `no time was left (${seconds(totalMs)} for all of it)`;
  }
  left(): number {
    return Math.max(0, this.until - performance.now());
  }
}

/**
 * The budget of a second copy: a cap of its own, as large as that of the run, since a cap bounds one read of a run's folder
 * and a run of the largest size must be able to come back, after a try that failed too. So a run reads up to four caps in time,
 * Gradle's copy and three tries, and holds two copies at once: nothing of one that is not taken is kept but the names of files.
 * Its reads end with the recovery's time; once the copy is judged, only by the cap.
 */
class CopyBudget extends ReadBudget {
  private time: RecoveryTime | null;
  constructor(limits: ReadLimits, time: RecoveryTime) {
    super(limits);
    this.time = time;
  }
  override entry(): boolean {
    return this.time?.left() !== 0 && super.entry();
  }
  override allowance(): number {
    return this.time?.left() === 0 ? 0 : super.allowance();
  }
  judged(): void {
    this.time = null;
  }
}

/**
 * Copies the run's whole folder from the device into a fresh folder below `into`, until `judge` takes a copy or the
 * tries end; every wait and try within `limits`.
 */
async function pullAgain(device: DeviceAccess, place: EmulatorRunPlace, limits: CopyLimits, time: RecoveryTime, judge: (folder: string) => Promise<Judged>): Promise<Second> {
  const { root, into, runId } = place;
  const { serial } = device;
  /** One call of adb, with what is left of the time as its limit; null, and no call, once there is none. */
  const adb = async (args: string[], most: number) => {
    const timeoutMs = Math.min(most, time.left());
    if (timeoutMs === 0) return null;
    const r = await device.run(adbCommand(device.env), ['-s', serial, ...args], { cwd: device.cwd, env: device.env, timeoutMs });
    return { ...r, said: adbSaid(r, timeoutMs), timeoutMs };
  };
  const remote = `${DEVICE_OUTPUT}/izzy-ds/${runId}`; // a run id holds only letters, digits and '-' (RUN_ID)
  let why = '';
  let onDevice: OnDevice = { kind: 'unknown', said: 'it was not asked' };
  /** An answer stays when a later question gets none. */
  const learn = (now: OnDevice): OnDevice => {
    if (now.kind !== 'unknown' || onDevice.kind === 'unknown') onDevice = now;
    return onDevice;
  };
  let tried = 0;
  const also = (now: string) => {
    why = why === '' ? now : `${why}; then ${now}`;
  };
  while (tried < limits.tries) {
    if (tried > 0) await new Promise((done) => setTimeout(done, Math.min(limits.pauseMs, time.left())));
    const back = await adb(['wait-for-device'], limits.waitMs);
    if (back === null) {
      also(time.words);
      break;
    }
    if (back.code !== 0) {
      const words = lastWords(back.stderr);
      const now = back.timedOut ? `${serial} did not come back within ${seconds(back.timeoutMs)}${words === '' ? '' : `: ${words}`}` : `${serial} could not be waited for: ${back.said}`;
      also(now);
      break;
    }
    const fresh = `${into}/from-device-${tried + 1}`;
    if (!(await place.intact())) {
      also(`${into} was no longer the folder this run made, so nothing was copied into it`);
      break;
    }
    try {
      await mkdirSafe(root, fresh); // refused when it exists: nothing but this pull writes there
    } catch (err) {
      why = `the folder ${fresh} for the copy could not be made (${(err as Error).message})`;
      break;
    }
    const pulled = await adb(['pull', remote, path.join(root, fresh)], limits.pullMs);
    if (pulled === null) {
      also(time.words);
      break;
    }
    tried += 1;
    const tries = `${tried} ${tried === 1 ? 'try' : 'tries'}, the last: `;
    if (pulled.code === 0) {
      if (time.left() === 0) {
        why = `${tries}the copy from ${serial} was not read; then ${time.words}`;
        break;
      }
      const got = await judge(`${fresh}/${runId}`);
      if ('taken' in got) return { kind: 'copied', taken: got.taken, tries: tried };
      why = `${tries}${got.why}`;
      learn(got.onDevice);
      continue; // the device may have dropped and come back in the middle of it: the next copy may hold more
    }
    why = `${tries}${pulled.said}`;
    const looked = await adb(['shell', lookLine(runId)], limits.listMs);
    if (looked !== null && learn(lookedAt(looked, looked.said)).kind === 'absent') break; // there is nothing to copy
  }
  return { kind: 'failed', why, onDevice };
}

/**
 * What the device has of an item: a `usable` one, which the reader accepted in a copy that was not judged; a file of that name
 * that nobody has read (`there`), or one with nothing in it (`empty`); `none`; or that is not known. Only a usable one is
 * known to have been lost in the copy.
 */
type Has = 'usable' | 'there' | 'empty' | 'none' | 'unknown';
const inState = (of: Map<string, State>, state: State) => [...of].filter(([, s]) => s === state).map(([key]) => key);

/** Why each planned unit has no whole answer in the copy that is judged; only a usable one of the device was lost in the copy. */
function whyNone(items: Items, hasResult: (key: string) => Has, hasPicture: (key: string) => Has): Map<string, string> {
  const why = (what: string, none: string, has: Has) => 'the emulator run planned it, but ' + {
    usable: `${what} was lost in the copy from the device, not in the audit (android:rendered:emulator says how many were, and why)`,
    there: `${what} did not reach the host; the device has a file of that name, so why is not known (android:rendered:emulator has the counts)`,
    empty: `the device has only an empty file for ${what}`,
    none,
    unknown: `${what} did not reach the host, and whether the device holds it is not known (android:rendered:emulator says why)`,
  }[has];
  return new Map([
    ...inState(items.results, 'missing').map((key) => [key, why('its result', 'the device holds no result for it, and no copy brought one', hasResult(key))] as const),
    ...inState(items.results, 'refused').map((key) => [key, 'the emulator run planned it, but its result is there and cannot be read (android:rendered:emulator names the file)'] as const),
    ...noPicture(items).map((key) => [key, why('the picture its result names', 'the device does not hold the picture its result names', hasPicture(key))] as const),
  ]);
}

/** "of 224 planned results 5 can be read, 1 is there and cannot be read or is refused, and 218 are missing; 1 picture that a result names is missing" */
function countsOf(items: Items): string {
  const [valid, refused, missing] = (['valid', 'refused', 'missing'] as const).map((state) => inState(items.results, state).length) as [number, number, number];
  const parts = [`${valid} can be read`];
  if (refused > 0) parts.push(`${refused} ${refused === 1 ? 'is there and cannot be read or is refused' : 'are there and cannot be read or are refused'}`);
  if (missing > 0) parts.push(`${missing} ${missing === 1 ? 'is' : 'are'} missing`);
  const results = parts.length < 3 ? parts.join(' and ') : `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`;
  const pictures = noPicture(items).length;
  const clauses = [`of ${items.results.size} planned results ${results}`];
  if (pictures > 0) clauses.push(pictures === 1 ? '1 picture that a result names is missing' : `${pictures} pictures that results name are missing`);
  return clauses.join('; ');
}

/** "Of 218 missing results emulator-5554 has a file of that name for 4 (why they did not arrive is not known) and none for 214."; '' for no keys. */
function deviceHas(serial: string, keys: string[], what: string, has: (key: string) => Has): string {
  if (keys.length === 0) return '';
  const missing = what.startsWith('missing');
  const n = (of: Has) => keys.filter((key) => has(key) === of).length;
  const parts: string[] = [];
  if (n('usable') > 0) parts.push(`a usable one for ${n('usable')}${missing ? ', lost in the copy and not in the audits,' : ''}`);
  if (n('there') > 0) parts.push(`a file of that name for ${n('there')}${missing ? ` (why ${n('there') === 1 ? 'it' : 'they'} did not arrive is not known)` : ''}`);
  if (n('empty') > 0) parts.push(`an empty file for ${n('empty')}`);
  if (n('none') > 0) parts.push(n('none') === keys.length ? 'none' : `none for ${n('none')}`);
  const [noun, ...rest] = what.split(' that '); // "result that cannot be read"
  return `Of ${count(keys.length, noun!)}${rest.length > 0 ? ` that ${rest.join(' that ')}` : ''} ${serial} has ${(parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`).replace(/,$/, '')}.`;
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
  const noted = budget.noted();
  const first = await collectEmulatorResults(root, buildDir, variant, runId, budget);
  const gradlesPictures = new Map<string, Checked>();
  const whole: EmulatorRun = { read: first, budget, pictures: gradlesPictures, noPlan: null, lost: new Map(), summary: null, note: null };
  if (first.cut || first.olderKit || (first.folder === null && first.problems.length > 0)) return whole;
  const time = new RecoveryTime(limits.totalMs);
  const firstItems = await itemsOf(root, first);
  if (isWhole(firstItems)) return whole;
  const missing = inState(firstItems.results, 'missing');
  const refused = inState(firstItems.results, 'refused');
  const pictures = noPicture(firstItems);
  const usable = new Set<string>(); // the files of these that the reader accepted in a copy that was not judged
  const pictureOf = (key: string) => first.results.get(key)!.screenshot!.path;

  const second = await pullAgain(device, place, limits, time, async (folder) => {
    const own = new CopyBudget(budget.limits, time);
    const read: EmulatorRead = { ...(await readRunFolder(root, folder, runId, 'emulator', own)), folder };
    if (read.cut) {
      const why = time.left() === 0 ? `the copy from ${serial} was not read to its end` : `the copy from ${serial} was not judged: ${own.exceeded()}`;
      return { why, onDevice: { kind: 'unknown', said: 'its copy was not read to its end' } };
    }
    const now = await itemsOf(root, read);
    const gone = leadOf(firstItems, now); // none without a plan: no result of Gradle's copy answers for a unit then
    // the words name what this copy brought back: results that Gradle's copy holds without a plan had arrived
    const back = { ...leadOf(now, first.planned === null ? await itemsOf(root, { ...first, planned: read.planned }) : firstItems), plan: now.plan && !firstItems.plan };
    const checked = new Map<string, Checked>();
    if (read.planned !== null && nothing(gone) && !nothing(back)) {
      // its pictures are read whole now, and by nobody later. One that is bad here may be good in Gradle's copy: only then
      // is a picture of that copy read
      for (const [key, size] of now.pictures) {
        if (size === 0) continue;
        const here = await screenshotFile(root, folder, read.results.get(key)!.screenshot!.path, own);
        checked.set(key, here);
        if (here.ok || (firstItems.pictures.get(key) ?? 0) === 0) continue;
        const gradles = gradlesPictures.get(key) ?? (await screenshotFile(root, first.folder!, pictureOf(key), budget));
        gradlesPictures.set(key, gradles);
        if (gradles.ok) gone.pictures.push(key);
      }
      back.pictures = back.pictures.filter((key) => checked.get(key)?.ok === true);
      if (time.left() === 0) return { why: `the copy from ${serial} was read, and no time was left to judge it`, onDevice: { kind: 'unknown', said: 'its copy was not judged' } };
      if (nothing(gone) && !nothing(back)) {
        own.judged();
        return { taken: { read, planned: read.planned, budget: own, checked, back, items: now } };
      }
    }
    const why = read.planned === null ? `the copy from ${serial} holds no plan that can be read` : nothing(gone) ? `the copy from ${serial} holds no more than Gradle's` : `the copy from ${serial} lacked ${inWords(gone)} that Gradle's copy holds`;
    // of what Gradle's copy lacks, which files this one has: they lie on the device
    const files = new Set((await readdir(path.join(root, folder)).catch(() => [])).filter((name) => PLAN_FILE.test(name)));
    const empty = new Set<string>();
    const found = (file: string, size: number | null) => {
      if (size !== null) files.add(file);
      if (size === 0) empty.add(file);
    };
    for (const key of [...missing, ...refused]) {
      found(ownFile(key), await sizeOf(root, `${folder}/${ownFile(key)}`));
      if (read.results.has(key)) usable.add(ownFile(key));
    }
    for (const key of pictures) {
      const file = pictureFile(pictureOf(key), runId);
      if (!path.posix.isAbsolute(file) && !file.startsWith('../')) found(file, await sizeOf(root, `${folder}/${file}`)); // a path out of the run's folder is no file of it
      if (checked.get(key)?.ok === true) usable.add(file);
    }
    return { why, onDevice: { kind: 'held', files, empty } };
  });
  const reached = `${buildDir}/${ADDITIONAL_OUTPUT}/${variant}AndroidTest/connected`;
  const again = `Run the check again; if it comes back, look at the connection to ${serial}`;

  if (second.kind === 'copied') {
    const { read, planned: itsPlan, budget: own, checked, back, items } = second.taken;
    budget.forgetNotesSince(noted); // the problems of Gradle's copy are nobody's now
    const lost = inWords(back, itsPlan.size); // only what this copy brought back is known to have been lost on the way
    const lacking = isWhole(items) ? '' : ` That copy is not whole either: ${countsOf(items)}.`;
    const note = `Gradle's copy from the device lost ${lost} of the emulator run, though Gradle succeeded; izzy-ds copied the run's folder again from ${serial}${second.tries > 1 ? ` (try ${second.tries})` : ''} and judged that copy.${lacking} The connection to the emulator most likely dropped: if this comes back, look at it before it fails a run`;
    return { read, budget: own, pictures: checked, noPlan: null, lost: whyNone(items, () => 'none', () => 'none'), summary: null, note };
  }

  const { onDevice, why } = second;
  const device_ = inWordsOf(serial, onDevice);
  if (first.planned === null) {
    return { ...whole, noPlan: `no plan of this run can be read: Gradle succeeded, but no <device>/izzy-ds/${runId}/planned-*.json that izzy-ds can read reached ${reached}. Copying the run's folder again from ${serial} did not help: ${why}. As for the device, ${device_}. So whether the connected test ran for this run id is not known. ${again}; if ${serial} holds no plan each time, update the kit (izzy-ds adopt proposes it)` };
  }
  /** What is known of one item on the device; an absent folder holds none. */
  const has = (file: string): Has => {
    if (usable.has(file)) return 'usable';
    if (onDevice.kind === 'held') return onDevice.empty.has(file) ? 'empty' : onDevice.files.has(file) ? 'there' : 'none';
    return onDevice.kind === 'absent' ? 'none' : 'unknown';
  };
  const hasResult = (key: string) => has(ownFile(key));
  const hasPicture = (key: string) => has(pictureFile(pictureOf(key), runId));
  const said = onDevice.kind === 'held'
    ? [deviceHas(serial, missing, 'missing result', hasResult), deviceHas(serial, refused, 'result that cannot be read or is refused', hasResult), deviceHas(serial, pictures, 'missing picture', hasPicture)].filter(Boolean).join(' ')
    : `As for the device, ${device_}.`;
  return {
    ...whole,
    lost: whyNone(firstItems, hasResult, hasPicture),
    summary: `Gradle succeeded, but its copy of the emulator run's files from the device is not whole: ${countsOf(firstItems)}. Copying the run's folder again from ${serial} did not help: ${why}. ${said} ${again}`,
  };
}
