import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COPY_AGAIN, DEVICE_OUTPUT, readEmulatorRun, type CopyLimits } from '../../../src/adapters/android/copy-again.js';
import { ADDITIONAL_OUTPUT } from '../../../src/adapters/android/emulator.js';
import type { ProcessResult, Runner } from '../../../src/adapters/android/exec.js';
import { ReadBudget, resultFile, RUN_LIMITS } from '../../../src/adapters/android/render-results.js';
import { deviceShell } from '../../helpers/device-shell.js';
import { tempDir } from '../../helpers/temp.js';

// real files of a real run (issue #258): its plan of 224 units and 10 of its results; see the README there
const REAL = path.resolve(import.meta.dirname, '../../fixtures/android/rendered/emulator-run');
const RUN = '62b1c6ed-6230-b2fe9649';
const PLAN = readdirSync(REAL).find((n) => n.startsWith('planned-'))!;
const NAMES = readdirSync(path.join(REAL, 'results')).sort();
const SERIAL = 'emulator-5554';
const CONNECTED = `app/build/${ADDITIONAL_OUTPUT}/debugAndroidTest/connected`;
const INTO = '.izzy-ds/cache/android/rendered/r1';
const FAST: CopyLimits = { ...COPY_AGAIN, pauseMs: 0 };

const ok = (stdout = ''): ProcessResult => ({ code: 0, stdout, stderr: '', timedOut: false, cut: [] });
const failed = (stderr: string): ProcessResult => ({ code: 1, stdout: '', stderr, timedOut: false, cut: [] });
const OFFLINE = 'adb: error: failed to get feature set: device offline'; // test input: adb's words for a connection that dropped

/** Test input: the real plan with only the units whose real results are here. */
const PLAN_OF_RESULTS = (() => {
  const plan = JSON.parse(readFileSync(path.join(REAL, PLAN), 'utf8')) as { planned: { component: string; state: string; matrixKey: string }[] };
  return JSON.stringify({ ...plan, planned: plan.planned.filter((u) => NAMES.includes(path.posix.basename(resultFile(u.component, u.state, u.matrixKey)))) });
})();

/**
 * A project whose build holds `host` of the real run's files as Gradle's copy, and an adb whose device is a folder with
 * `device` of them. `pulls` gives the results that the first pulls end with, having copied one odd file.
 */
function scene(how: { host: string[] | null; device: string[] | null; pulls?: ProcessResult[]; wait?: ProcessResult | (() => ProcessResult); list?: (ProcessResult | 'the device')[]; plan?: 'of the results'; takes?: Record<string, number>; intactTakes?: number }) {
  const root = tempDir('izzy-ds-copy-');
  const sdcard = tempDir('izzy-ds-device-');
  const onDevice = path.join(sdcard, 'googletest/test_outputfiles');
  const lay = (dir: string, files: string[]) => {
    mkdirSync(path.join(dir, 'results'), { recursive: true });
    for (const f of files) cpSync(path.join(REAL, f), path.join(dir, f));
  };
  const host = path.join(root, CONNECTED, 'test(AVD) - 15/izzy-ds', RUN);
  mkdirSync(path.join(root, CONNECTED, 'test(AVD) - 15'), { recursive: true });
  mkdirSync(path.join(root, INTO), { recursive: true });
  if (how.host !== null) lay(host, how.host);
  const deviceRuns = path.join(onDevice, 'izzy-ds');
  mkdirSync(deviceRuns, { recursive: true });
  if (how.device !== null) lay(path.join(deviceRuns, RUN), how.device);
  if (how.plan !== undefined) for (const dir of [host, path.join(deviceRuns, RUN)]) if (existsSync(path.join(dir, PLAN))) writeFileSync(path.join(dir, PLAN), PLAN_OF_RESULTS);
  const after = new Map<number, () => void>(); // what happens on the device once the nth pull has ended
  let pulled = 0;
  let looks = 0;
  const calls: { args: string[]; timeoutMs: number }[] = [];
  const pulls = [...(how.pulls ?? [])];
  const local = (remote: string) => {
    expect(remote.startsWith(`${DEVICE_OUTPUT}/`)).toBe(true);
    return path.join(onDevice, remote.slice(DEVICE_OUTPUT.length + 1));
  };
  const run: Runner = async (cmd, args, opts) => {
    calls.push({ args, timeoutMs: opts.timeoutMs });
    if (how.takes?.[args[2]!] !== undefined) {
      const then = performance.now() + how.takes[args[2]!]!;
      vi.spyOn(performance, 'now').mockImplementation(() => then);
    }
    expect([cmd, args[0], args[1]]).toEqual(['adb', '-s', SERIAL]);
    if (args[2] === 'wait-for-device') return (typeof how.wait === 'function' ? how.wait() : how.wait) ?? ok();
    if (args[2] === 'pull') {
      const next = pulls.shift();
      pulled += 1;
      if (next !== undefined) {
        // what a pull that fails leaves (adb's source: the files before the one that failed): here a file no copy may hold
        mkdirSync(path.join(args[4]!, RUN, 'results'), { recursive: true });
        writeFileSync(path.join(args[4]!, RUN, 'results/left-by-a-failed-pull.json'), '{');
        return next;
      }
      const from = local(args[3]!);
      if (!existsSync(from)) return failed(`adb: error: failed to stat remote object '${args[3]}': No such file or directory`);
      cpSync(from, path.join(args[4]!, path.basename(from)), { recursive: true }); // into a folder that exists: as a child of it
      after.get(pulled)?.();
      return ok(`${args[3]}: files pulled`);
    }
    if (args[2] === 'shell') {
      const answer = how.list?.[Math.min(looks++, how.list.length - 1)] ?? 'the device'; // the last one stays
      if (answer !== 'the device') return answer;
      return deviceShell(args[3]!, sdcard);
    }
    throw new Error(`unexpected call ${args.join(' ')}`);
  };
  const made = statSync(path.join(root, INTO)).ino;
  const intact = async () => {
    if (how.intactTakes !== undefined) {
      const then = performance.now() + how.intactTakes;
      vi.spyOn(performance, 'now').mockImplementation(() => then);
    }
    return lstatSync(path.join(root, INTO)).ino === made;
  };
  const read = (limits = FAST, budget = new ReadBudget()) => readEmulatorRun({ run, env: {}, cwd: root, serial: SERIAL }, { root, buildDir: 'app/build', variant: 'debug', runId: RUN, into: INTO, intact }, budget, limits);
  return { root, host, sdcard, onDevice: deviceRuns, calls, read, afterPull: (n: number, then: () => void) => after.set(n, then), asked: () => calls.map((c) => c.args[2]) };
}

const ALL = [PLAN, ...NAMES.map((n) => `results/${n}`)];
const but = (...lost: string[]) => ALL.filter((f) => !lost.includes(f));
const GAP = NAMES.slice(3, 7).map((n) => `results/${n}`); // an unbroken block of names, as the real run lost

describe('readEmulatorRun: a copy from the device that is not whole (#258)', () => {
  it('reads the real files as this kit writes them', async () => {
    const s = scene({ host: ALL, device: ALL });
    const { read } = await s.read();
    expect(read).toMatchObject({ problems: [], olderKit: false });
    expect(read.results.size).toBe(NAMES.length);
    expect(read.planned!.size).toBe(224);
  });

  it('copies the whole folder of the run again when results are missing, reads that copy alone, and says how many were lost', async () => {
    const s = scene({ host: but(...GAP), device: ALL });
    const got = await s.read();
    expect(s.asked()).toEqual(['wait-for-device', 'pull']);
    expect(s.calls[1]!.args[3]).toBe(`${DEVICE_OUTPUT}/izzy-ds/${RUN}`);
    expect(got.read.results.size).toBe(NAMES.length);
    expect(got.read.folder!.startsWith(`${INTO}/`)).toBe(true);
    for (const f of ALL) expect(readFileSync(path.join(s.root, got.read.folder!, f)), f).toEqual(readFileSync(path.join(REAL, f)));
    expect(got.note).toMatch(/Gradle's copy from the device lost 4 of 224 results .*copied .*again from emulator-5554/);
  });

  // what the reader does with such a file today: a problem of the run ("not valid JSON"), and its unit has no result
  it.each([['cut short', (b: Buffer) => b.subarray(0, 20_000)], ['empty', () => Buffer.alloc(0)]])('takes a result that is %s in Gradle\'s copy for a lost one', async (_why, cut) => {
    const s = scene({ host: ALL, device: ALL });
    const file = path.join(s.host, GAP[0]!);
    writeFileSync(file, cut(readFileSync(file)));
    const got = await s.read();
    expect(got.read.problems).toEqual([]);
    expect(got.read.results.size).toBe(NAMES.length);
    expect(got.note).toMatch(/lost 1 of 224 results/);
  });

  // review 1 of #259, finding 8: both were told as "the plan, and with it all 224 results"; this device holds 10 of them
  it.each([
    ['the plan', but(PLAN), /lost the plan of the emulator run, though Gradle succeeded/],
    ['the whole folder', null, /lost the plan and 10 of 224 results of the emulator run, though Gradle succeeded/],
  ])('copies again when %s is lost, and says what was brought back and what is lacking still', async (_why, host, lost) => {
    const got = await scene({ host, device: ALL }).read();
    expect(got.read.planned!.size).toBe(224);
    expect(got.read.results.size).toBe(NAMES.length);
    expect(got.noPlan).toBeNull();
    expect(got.note).toMatch(lost);
    expect(got.note).toContain('That copy is not whole either: of 224 planned results 10 can be read and 214 are missing.');
  });

  it('copies again when the plan is cut short', async () => {
    const s = scene({ host: ALL, device: ALL });
    writeFileSync(path.join(s.host, PLAN), readFileSync(path.join(s.host, PLAN)).subarray(0, 9_000));
    const got = await s.read();
    expect(got.read).toMatchObject({ problems: [] });
    expect(got.read.planned!.size).toBe(224);
  });

  it('tries again after a pull that failed', async () => {
    const s = scene({ host: but(...GAP), device: ALL, pulls: [failed(OFFLINE), failed(OFFLINE)] });
    const got = await s.read();
    const into = s.calls.filter((c) => c.args[2] === 'pull').map((c) => c.args[4]);
    expect(new Set(into).size).toBe(3); // a folder of its own for each, so that nothing an earlier one left is read (review 1 of #259, finding 12)
    expect(got.read.problems).toEqual([]);
    expect(readdirSync(path.join(s.root, got.read.folder!, 'results')).sort()).toEqual(NAMES);
    expect(got.read.results.size).toBe(NAMES.length);
    expect(got.summary).toBeNull();
  });

  it('after three pulls that failed says the counts, adb\'s own words and what the device still holds; Gradle\'s copy stays the one read', async () => {
    const s = scene({ host: but(...GAP), device: ALL, pulls: [failed(OFFLINE), failed(OFFLINE), failed(OFFLINE)] });
    const got = await s.read();
    expect(s.asked().filter((a) => a === 'pull')).toHaveLength(3);
    expect(got.note).toBeNull();
    expect(got.read.folder).toBe(path.relative(s.root, s.host));
    expect(got.read.results.size).toBe(NAMES.length - GAP.length);
    // 224 planned: 6 results arrived, and of the 218 others this device holds the 4 of the gap (the fixture has 10 results)
    expect(got.summary).toContain('of 224 planned results 6 can be read and 218 are missing');
    expect(got.summary).toContain(OFFLINE);
    expect(got.summary).toContain('Of 218 missing results emulator-5554 has a file of that name for 4 (why they did not arrive is not known) and none for 214.');
    const lost = [...got.lost.values()];
    // a name in a listing: nobody has read that file, so nothing says that the copy lost it (review 2 of #259, finding 8)
    expect(lost.filter((why) => /its result did not reach the host; the device has a file of that name, so why is not known/.test(why))).toHaveLength(4);
    expect(`${got.summary}${lost.join('')}`).not.toMatch(/lost in the copy/);
    expect(lost.filter((why) => /the device holds no result for it/.test(why))).toHaveLength(214);
  });

  it('says so when the device can no longer be asked, and does not try a device that is gone twice', async () => {
    const s = scene({ host: but(...GAP), device: ALL, wait: { code: null, stdout: '', stderr: '', timedOut: true, cut: [] } });
    const got = await s.read();
    expect(s.asked()).toEqual(['wait-for-device']);
    expect(got.summary).toMatch(/emulator-5554 did not come back within 60 s/);
    expect(got.summary).toMatch(/what emulator-5554 holds of the run is not known/);
  });

  it('a result the device does not hold either is not called lost in the copy', async () => {
    const s = scene({ host: but(GAP[0]!), device: but(GAP[0]!) });
    const got = await s.read();
    expect(got.read.folder).toBe(path.relative(s.root, s.host)); // no more in the second copy: Gradle's is judged
    expect(got.note).toBeNull();
    expect(got.lost.size).toBe(224 - 9);
    for (const why of got.lost.values()) expect(why).toMatch(/the device holds no result for it/);
  });

  // review 1 of #259, finding 3: the second copy took the place of the first whatever it held
  it.each([
    ['gone from the device', (file: string) => rmSync(file)],
    ['cut short on the device', (file: string) => writeFileSync(file, readFileSync(file).subarray(0, 20_000))],
  ])('keeps Gradle\'s copy when a result it holds is %s, though the second copy has others', async (_why, spoil) => {
    const s = scene({ host: but(...GAP), device: ALL });
    const [kept] = NAMES; // in Gradle's copy
    spoil(path.join(s.onDevice, RUN, 'results', kept!));
    const got = await s.read();
    expect(s.asked().filter((a) => a === 'pull')).toHaveLength(3); // each try may bring a better one
    expect(got.read.folder).toBe(path.relative(s.root, s.host));
    expect(got.read.results.size).toBe(NAMES.length - GAP.length);
    expect(got.read.problems).toEqual([]);
    expect(got.note).toBeNull();
    expect(got.summary).toMatch(/lacked 1 result that Gradle's copy holds/);
    // the reader accepted those 4 in a copy that was not judged: these were lost on the way
    expect(got.summary).toContain('Of 218 missing results emulator-5554 has a usable one for 4, lost in the copy and not in the audits, and none for 214.');
    expect([...got.lost.values()].filter((why) => /its result was lost in the copy from the device, not in the audit/.test(why))).toHaveLength(4);
  });

  it('takes a later try that holds all and more', async () => {
    const s = scene({ host: but(...GAP), device: ALL });
    const kept = path.join(s.onDevice, RUN, 'results', NAMES[0]!);
    rmSync(kept);
    s.afterPull(1, () => cpSync(path.join(REAL, 'results', NAMES[0]!), kept));
    const got = await s.read();
    expect(s.asked().filter((a) => a === 'pull')).toHaveLength(2);
    expect(got.read.results.size).toBe(NAMES.length);
    expect(got.note).toMatch(/lost 4 of 224 results .*\(try 2\)/);
  });

  it('a stray file neither starts a copy nor counts for one', async () => {
    // test input: a plan of the 10 units whose real results are here, so that a copy of it can be whole
    const s = scene({ host: ALL, device: ALL, plan: 'of the results' });
    writeFileSync(path.join(s.host, 'results/odd.json'), '{');
    const got = await s.read();
    expect(s.calls).toEqual([]);
    expect(got.read.problems).toEqual([expect.stringMatching(/^results\/odd\.json: not valid JSON/)]);
    // a stray that names a planned unit: the reader accepts no result for that unit, so it is one that is lacking
    const twice = scene({ host: ALL, device: ALL, plan: 'of the results' });
    cpSync(path.join(twice.host, GAP[0]!), path.join(twice.host, 'results/second.json'));
    expect((await twice.read()).read).toMatchObject({ problems: [], unitProblems: new Map(), folder: expect.stringContaining('/from-device-1/') });
    // and beside a lost result: the second copy is judged, which has none of it
    const both = scene({ host: but(...GAP), device: ALL, plan: 'of the results' });
    writeFileSync(path.join(both.host, 'results/odd.json'), '{');
    expect(await both.read()).toMatchObject({ read: { problems: [] }, summary: null });
  });

  // review 1 of #259, finding 6: everything missing was a loss in the copy, a refused result had arrived, and a picture was on the device with its result
  const withPicture = (dir: string, name: string) => { // test input: the real run took no picture on the emulator
    const file = path.join(dir, name);
    writeFileSync(file, readFileSync(file, 'utf8').replace('"screenshot":null', '"screenshot":{"path":"screenshots/a.png","roborazzi":null}'));
  };
  it('counts results that can be read, that cannot and that are missing apart, and missing pictures too', async () => {
    const s = scene({ host: but(...GAP), device: ALL, pulls: [failed(OFFLINE), failed(OFFLINE), failed(OFFLINE)] });
    const [cut, pictured] = [`results/${NAMES[0]!}`, `results/${NAMES[1]!}`];
    writeFileSync(path.join(s.host, cut), readFileSync(path.join(s.host, cut)).subarray(0, 20_000));
    withPicture(s.host, pictured);
    const { summary, lost, read } = await s.read();
    expect(read.results.size).toBe(5);
    expect(summary).toContain('of 224 planned results 5 can be read, 1 is there and cannot be read or is refused, and 218 are missing; 1 picture that a result names is missing');
    expect(summary).toContain('Of 218 missing results emulator-5554 has a file of that name for 4 (');
    expect(summary).toContain('Of 1 result that cannot be read or is refused emulator-5554 has a file of that name for 1.');
    expect(summary).toContain('Of 1 missing picture emulator-5554 has none.'); // its result is there: that says nothing of the picture
    const why = (name: string) => [...lost].find(([key]) => resultFile(...(JSON.parse(key) as [string, string, string])) === name)?.[1];
    expect(why(cut)).toMatch(/its result is there and cannot be read/);
    expect(why(pictured)).toMatch(/the device does not hold the picture its result names/);
    expect(why(GAP[0]!)).toMatch(/the device has a file of that name/);
    expect(lost.size).toBe(220);
  });

  it('says an empty file on the device is empty, and nothing of it when the device gave no answer', async () => {
    const s = scene({ host: ALL, device: ALL, plan: 'of the results', pulls: [failed(OFFLINE), failed(OFFLINE), failed(OFFLINE)] });
    for (const dir of [s.host, path.join(s.onDevice, RUN)]) withPicture(dir, GAP[0]!);
    mkdirSync(path.join(s.onDevice, RUN, 'screenshots'));
    writeFileSync(path.join(s.onDevice, RUN, 'screenshots/a.png'), '');
    const got = await s.read();
    expect(got.summary).toContain('of 10 planned results 10 can be read; 1 picture that a result names is missing');
    expect(got.summary).toContain('Of 1 missing picture emulator-5554 has an empty file for 1.');
    expect([...got.lost.values()]).toEqual([expect.stringMatching(/the device has only an empty file for the picture its result names/)]);

    const unasked = await scene({ host: but(...GAP), device: ALL, pulls: [failed(OFFLINE), failed(OFFLINE), failed(OFFLINE)], list: [failed(OFFLINE)] }).read();
    expect(unasked.summary).not.toMatch(/lost in the copy/);
    for (const why of unasked.lost.values()) expect(why).toMatch(/did not reach the host, and whether the device holds it is not known/);
  });

  it('a list of the device\'s files that was cut says nothing of what it holds (issue #107)', async () => {
    const some = `./${PLAN}\nizzy-ds:empty\nizzy-ds:held\n`; // test input: what is left of a list without its middle
    const got = await scene({ host: but(...GAP), device: ALL, pulls: [failed(OFFLINE), failed(OFFLINE), failed(OFFLINE)], list: [{ ...ok(some), cut: ['stdout'] }] }).read();
    expect(got.summary).toMatch(/what emulator-5554 holds of the run is not known: its list of files is longer than the 16 MiB izzy-ds keeps/);
    expect(got.lost.size).toBeGreaterThan(0);
    for (const why of got.lost.values()) expect(why).toMatch(/whether the device holds it is not known/);
  });

  // review 1 of #259, finding 7
  const GONE = [failed(OFFLINE), failed(OFFLINE), failed(OFFLINE)];
  it('without a plan it says what is missing and what the device holds, and never whether the tests ran', async () => {
    const absent = await scene({ host: null, device: null }).read();
    expect(absent.noPlan).toMatch(/emulator-5554 holds no folder of this run/);
    expect(absent.noPlan).toMatch(/failed to stat remote object/); // adb's own words stay
    const unasked = await scene({ host: null, device: ALL, pulls: GONE, list: [failed('adb: device offline')] }).read();
    expect(unasked.noPlan).toContain(OFFLINE);
    expect(unasked.noPlan).toMatch(/what emulator-5554 holds of the run is not known: adb: device offline/);
    const held = await scene({ host: null, device: ALL, pulls: GONE }).read();
    expect(held.noPlan).toMatch(/emulator-5554 holds the run's folder, with its plan/);
    const noPlan = await scene({ host: but(PLAN), device: but(PLAN) }).read();
    expect(noPlan.noPlan).toMatch(/emulator-5554 holds the run's folder, without a plan/);
    for (const { noPlan: said } of [absent, unasked, held, noPlan]) {
      expect(said).toMatch(/whether the connected test ran for this run id is not known/);
      expect(said).not.toMatch(/the (connected )?tests? did not run/);
    }
  });

  it.each<[string, (sdcard: string) => string]>([
    ["the run's folder cannot be listed", (sdcard) => path.join(sdcard, 'googletest/test_outputfiles/izzy-ds', RUN)],
    ['a folder in it cannot be listed', (sdcard) => path.join(sdcard, 'googletest/test_outputfiles/izzy-ds', RUN, 'results')],
    ['a folder above it cannot be entered', (sdcard) => path.join(sdcard, 'googletest/test_outputfiles')],
  ])('where %s, the device is not said to lack anything', async (_why, folder) => {
    const s = scene({ host: but(...GAP), device: ALL, pulls: GONE });
    chmodSync(folder(s.sdcard), 0o000);
    const got = await s.read();
    chmodSync(folder(s.sdcard), 0o755);
    expect(got.summary).toMatch(/what emulator-5554 holds of the run could not be read: .+/);
    expect(got.summary).not.toMatch(/holds no|still holds|could not be asked/);
    expect(got.summary).toContain(OFFLINE);
  });

  it('a file in the place of the run\'s folder is not an absent folder', async () => {
    const s = scene({ host: but(...GAP), device: null, pulls: GONE });
    writeFileSync(path.join(s.onDevice, RUN), '');
    expect((await s.read()).summary).toMatch(/what emulator-5554 holds of the run could not be read: .+/);
  });

  it('keeps what adb said, also of a wait that did not end and of the try before it, and not without end', async () => {
    const waits = [ok(), { code: null, stdout: '', stderr: 'error: protocol fault', timedOut: true, cut: [] }]; // test inputs
    const got = await scene({ host: but(...GAP), device: ALL, pulls: GONE, wait: () => waits.shift()! }).read();
    expect(got.summary).toMatch(/did not come back within 60 s: error: protocol fault/);
    expect(got.summary).toContain(OFFLINE);
    // an answer of the device stays when a later question gets none
    const later = await scene({ host: but(...GAP), device: ALL, pulls: GONE, list: ['the device', failed(OFFLINE)] }).read();
    expect(later.summary).toContain('Of 218 missing results emulator-5554 has a file of that name for 4');
    const long = await scene({ host: but(...GAP), device: ALL, pulls: [1, 2, 3].map(() => failed('x'.repeat(100_000))) }).read();
    expect(long.summary!.length).toBeLessThan(3_000);
  });

  it('never reads another run: not its folder on the device, not its file inside this one', async () => {
    const s = scene({ host: but(...GAP), device: but(...GAP) });
    // the same real files as another run's folder, and one of the lost results as another run wrote it (its run id changed: test input)
    cpSync(path.join(s.onDevice, RUN), path.join(s.onDevice, 'other-run'), { recursive: true });
    for (const f of GAP) cpSync(path.join(REAL, f), path.join(s.onDevice, 'other-run', f));
    writeFileSync(path.join(s.onDevice, RUN, GAP[0]!), readFileSync(path.join(REAL, GAP[0]!), 'utf8').replace(RUN, 'other-run'));
    const got = await s.read();
    expect(new Set(s.calls.filter((c) => c.args[2] === 'pull').map((c) => c.args[3]))).toEqual(new Set([`${DEVICE_OUTPUT}/izzy-ds/${RUN}`]));
    expect(got.read.results.size).toBe(NAMES.length - GAP.length);
    expect(got.note).toBeNull(); // the other run's file brought nothing back
    expect(readdirSync(path.join(s.root, INTO), { recursive: true }).filter((f) => String(f).includes('other-run'))).toEqual([]);
  });

  it('asks for a picture a result names and Gradle\'s copy lacks', async () => {
    const PNG = path.resolve(REAL, '../example/capture.png');
    const s = scene({ host: ALL, device: ALL });
    // test input: the real run took no picture on the emulator, so one of its results is given one here, on both sides
    for (const dir of [s.host, path.join(s.onDevice, RUN)]) {
      const file = path.join(dir, GAP[0]!);
      writeFileSync(file, readFileSync(file, 'utf8').replace('"screenshot":null', '"screenshot":{"path":"screenshots/a.png","roborazzi":null}'));
    }
    mkdirSync(path.join(s.onDevice, RUN, 'screenshots'));
    cpSync(PNG, path.join(s.onDevice, RUN, 'screenshots/a.png'));
    const got = await s.read();
    expect(existsSync(path.join(s.root, got.read.folder!, 'screenshots/a.png'))).toBe(true);
    expect(got.note).toMatch(/lost 1 picture of the emulator run, though/); // the result had arrived
  });

  it('says nothing of a lack where the second copy is whole', async () => {
    const got = await scene({ host: but(PLAN, ...GAP), device: ALL, plan: 'of the results' }).read();
    expect(got.note).toMatch(/lost the plan and 4 of 10 results of the emulator run, though/);
    expect(got.note).not.toMatch(/not whole/);
    expect(got.lost.size).toBe(0);
  });

  it('asks nothing of the device for a kit that is too old, a read cut by its budget or two device folders', async () => {
    const two = scene({ host: but(...GAP), device: ALL });
    cpSync(path.join(two.root, CONNECTED, 'test(AVD) - 15'), path.join(two.root, CONNECTED, 'other'), { recursive: true });
    expect((await two.read()).read.problems).toEqual([expect.stringContaining('2 device folders hold run')]);
    expect(two.calls).toEqual([]);
    const old = scene({ host: ALL, device: ALL });
    const file = path.join(old.host, GAP[0]!);
    const result = JSON.parse(readFileSync(file, 'utf8')) as { a11y: Record<string, unknown>[] };
    // test input: the result as a kit from before #214 wrote it, without the keys that came then
    for (const a of result.a11y) for (const k of ['elementKind', 'elementWindow', 'elementUnplaced', 'elementId']) delete a[k];
    writeFileSync(file, JSON.stringify(result));
    expect((await old.read()).read.olderKit).toBe(true);
    expect(old.calls).toEqual([]);
    const cut = scene({ host: but(...GAP), device: ALL });
    expect((await cut.read(FAST, new ReadBudget({ ...RUN_LIMITS, entries: 3 }))).read.cut).toBe(true);
    expect(cut.calls).toEqual([]);
  });

  it('a folder that is already there is not copied into', async () => {
    const s = scene({ host: but(...GAP), device: ALL });
    mkdirSync(path.join(s.root, INTO, 'from-device-1'));
    const got = await s.read();
    expect(s.asked()).toEqual(['wait-for-device']);
    expect(got.summary).toMatch(/from-device-1 for the copy could not be made/);
  });

  // review 1 of #259, finding 1: the folder may be replaced while adb is waited for
  it('looks at the run\'s folder again before each try, and copies nothing into another one', async () => {
    const waits: (() => ProcessResult)[] = [ok, () => {
      const into = path.join(s.root, INTO);
      renameSync(into, `${into}-moved`);
      mkdirSync(path.join(s.root, 'elsewhere'));
      symlinkSync(path.join(s.root, 'elsewhere'), into);
      return ok();
    }];
    const s = scene({ host: but(...GAP), device: ALL, pulls: [failed(OFFLINE)], wait: () => waits.shift()!() });
    const got = await s.read();
    expect(s.asked().filter((a) => a === 'pull')).toHaveLength(1);
    expect(readdirSync(path.join(s.root, 'elsewhere'))).toEqual([]);
    expect(got.summary).toMatch(/device offline; then \.izzy-ds\/cache\/android\/rendered\/r1 was no longer the folder this run made/);
  });

  it('bounds the whole recovery', async () => {
    expect(COPY_AGAIN).toMatchObject({ totalMs: 180_000, tries: 3 });
    const s = scene({ host: but(...GAP), device: ALL, pulls: [failed(OFFLINE), failed(OFFLINE), failed(OFFLINE)] });
    await s.read({ ...FAST, totalMs: 50_000 });
    for (const c of s.calls) expect(c.timeoutMs).toBeLessThanOrEqual(50_000);
    const none = scene({ host: but(...GAP), device: ALL });
    const got = await none.read({ ...FAST, totalMs: 0 });
    expect(none.calls).toEqual([]);
    expect(got.summary).toMatch(/no time was left \(0 s for all of it\)/);
  });

  // review 1 of #259, finding 10
  describe('what it reads', () => {
    const pictured = (host: Buffer | null, device: Buffer) => {
      const s = scene({ host: ALL, device: ALL, plan: 'of the results' });
      for (const [dir, bytes] of [[s.host, host], [path.join(s.onDevice, RUN), device]] as const) {
        withPicture(dir, GAP[0]!);
        mkdirSync(path.join(dir, 'screenshots'));
        if (bytes !== null) writeFileSync(path.join(dir, 'screenshots/a.png'), bytes);
      }
      return s;
    };
    const PNG = readFileSync(path.resolve(REAL, '../example/capture.png'));

    it('only looks whether a picture is there and not empty: what is in it is for the check of the copy that is judged', async () => {
      const text = pictured(Buffer.from('no picture\n'), PNG); // test input
      const got = await text.read();
      expect(text.calls).toEqual([]);
      expect(got).toMatchObject({ summary: null, note: null });
      const empty = await pictured(Buffer.alloc(0), PNG).read();
      expect(empty.note).toMatch(/lost 1 picture/);
    });

    it('does not judge a second copy whose picture is shorter than the one Gradle brought', async () => {
      const s = pictured(PNG, PNG.subarray(0, 40));
      rmSync(path.join(s.host, GAP[1]!));
      const got = await s.read();
      expect(got.read.folder).toBe(path.relative(s.root, s.host));
      expect(got.summary).toMatch(/lacked 1 picture that Gradle's copy holds/);
    });

    // review 2 of #259, finding 2
    const corrupt = Buffer.concat([Buffer.from('no picture'), PNG.subarray(10)]); // test input: of the same size
    it('does not judge a second copy whose picture is no picture where the one Gradle brought is', async () => {
      const s = pictured(PNG, corrupt);
      rmSync(path.join(s.host, GAP[1]!));
      const got = await s.read();
      expect(got.read.folder).toBe(path.relative(s.root, s.host));
      expect(got.summary).toMatch(/lacked 1 picture that Gradle's copy holds/);
      expect([...got.pictures.values()]).toEqual([{ ok: true, file: 'screenshots/a.png' }]); // read for that, and not again
    });

    it('judges it where that picture is bad in both, and gives what it found in each picture to the check', async () => {
      const s = pictured(corrupt, corrupt);
      rmSync(path.join(s.host, GAP[1]!));
      const got = await s.read();
      expect(got.note).toMatch(/lost 1 of 10 results of the emulator run/);
      expect([...got.pictures.values()]).toEqual([{ ok: false, detail: expect.stringMatching(/is not a PNG image/) }]);
      const good = pictured(null, PNG);
      expect([...(await good.read()).pictures.values()]).toEqual([{ ok: true, file: 'screenshots/a.png' }]);
    });

    it('does not count a picture that is none as more', async () => {
      const s = pictured(Buffer.alloc(0), corrupt);
      const got = await s.read();
      expect(got.read.folder).toBe(path.relative(s.root, s.host));
      expect(got.summary).toMatch(/holds no more than Gradle's/);
    });

    it('does not fail a recovered run for the problems of the copy that is not judged', async () => {
      const s = scene({ host: ALL, device: ALL, plan: 'of the results' });
      for (const f of GAP) writeFileSync(path.join(s.host, f), '{'); // 4 problems, where 2 are kept
      const budget = new ReadBudget({ ...RUN_LIMITS, diagnostics: 2 });
      budget.note(); // one of the JVM's run, which was read before
      const got = await s.read(FAST, budget);
      expect(got.note).toMatch(/lost 4 of 10 results/);
      expect(budget.exceeded()).toBeNull();
      expect(got.budget.exceeded()).toBeNull();
      expect([budget.note(), budget.note()]).toEqual([true, false]); // that one still counts
    });

    it('keeps them when Gradle\'s copy is judged', async () => {
      const s = scene({ host: ALL, device: null, plan: 'of the results' });
      for (const f of GAP) writeFileSync(path.join(s.host, f), '{');
      const budget = new ReadBudget({ ...RUN_LIMITS, diagnostics: 2 });
      expect((await s.read(FAST, budget)).note).toBeNull();
      expect(budget.exceeded()).toMatch(/more than 2 problems/);
    });

    it('reads each copy under a cap of its own, of the same size', async () => {
      const s = scene({ host: but(GAP[0]!), device: ALL, plan: 'of the results' });
      const entries = 12; // the plan, the folder of the results and the 10 of them: all of one copy, and not two
      const got = await s.read(FAST, new ReadBudget({ ...RUN_LIMITS, entries }));
      expect(got.note).toMatch(/lost 1 of 10 results/);
    });
  });

  // review 2 of #259, findings 1, 6 and 7: what is compared is what the strict reader accepted, never a file at a place or a problem text
  it('does not take a copy in which a stray file makes the reader refuse a result that Gradle\'s copy holds', async () => {
    const s = scene({ host: but(...GAP), device: ALL });
    const [kept] = NAMES;
    cpSync(path.join(s.onDevice, RUN, 'results', kept!), path.join(s.onDevice, RUN, 'results/second.json')); // its own file is whole beside it
    const got = await s.read();
    expect(got.read.folder).toBe(path.relative(s.root, s.host));
    expect(got.read.results.size).toBe(NAMES.length - GAP.length);
    expect(got.summary).toMatch(/lacked 1 result that Gradle's copy holds/);
  });

  it('asks nothing of the device for a plan of another run beside a whole copy', async () => {
    const s = scene({ host: ALL, device: ALL, plan: 'of the results' });
    writeFileSync(path.join(s.host, 'planned-other.json'), readFileSync(path.join(s.host, PLAN), 'utf8').replace(RUN, 'other-run')); // test input
    const got = await s.read();
    expect(s.calls).toEqual([]);
    expect(got.read.problems).toEqual([expect.stringMatching(/^planned-other\.json: written by run "other-run"/)]);
  });

  it('asks nothing of the device for a result that no plan names, and counts none as more', async () => {
    const unplanned = (dir: string) => { // test input: the plan without the unit of GAP[0], whose result stays
      const plan = JSON.parse(PLAN_OF_RESULTS) as { planned: { component: string; state: string; matrixKey: string }[] };
      writeFileSync(path.join(dir, PLAN), JSON.stringify({ ...plan, planned: plan.planned.filter((u) => resultFile(u.component, u.state, u.matrixKey) !== GAP[0]) }));
    };
    const s = scene({ host: ALL, device: ALL });
    unplanned(s.host);
    withPicture(s.host, GAP[0]!); // and it lacks its picture
    const got = await s.read();
    expect(s.calls).toEqual([]);
    expect(got).toMatchObject({ summary: null, note: null });

    const more = scene({ host: but(GAP[0]!, GAP[1]!), device: but(GAP[1]!) });
    for (const dir of [more.host, path.join(more.onDevice, RUN)]) unplanned(dir);
    expect((await more.read()).read.folder).toBe(path.relative(more.root, more.host));
  });

  // review 2 of #259, finding 3: the size of a plan that nobody read was asked for
  it('takes no copy without a plan, whatever else it brings', async () => {
    const s = scene({ host: but(PLAN), device: but(PLAN) });
    for (const dir of [s.host, path.join(s.onDevice, RUN)]) withPicture(dir, GAP[0]!);
    mkdirSync(path.join(s.onDevice, RUN, 'screenshots'));
    cpSync(path.resolve(REAL, '../example/capture.png'), path.join(s.onDevice, RUN, 'screenshots/a.png'));
    const got = await s.read();
    expect(got.read.folder).toBe(path.relative(s.root, s.host));
    expect(got.noPlan).toMatch(/no plan of this run can be read/);
    expect(got.note).toBeNull();
  });

  // review 1 of #259, finding 9
  describe('its time', () => {
    let now: number; // test input: the monotonic clock, moved on by what a step is said to take
    beforeEach(() => {
      now = 5_000;
      vi.spyOn(performance, 'now').mockImplementation(() => now);
    });
    afterEach(() => void vi.restoreAllMocks());
    const lost = (how: Partial<Parameters<typeof scene>[0]>) => scene({ host: but(...GAP), device: ALL, ...how });

    it('is not made longer by a wall clock that is set back, and no step starts once it is used', async () => {
      let wall = 1e12;
      vi.spyOn(Date, 'now').mockImplementation(() => (wall -= 60_000));
      const s = lost({ pulls: [failed(OFFLINE), failed(OFFLINE), failed(OFFLINE)], takes: { 'wait-for-device': 20_000, pull: 30_000, shell: 5_000 } });
      const got = await s.read({ ...FAST, totalMs: 75_000 });
      expect(s.calls.map((c) => [c.args[2], c.timeoutMs])).toEqual([
        ['wait-for-device', 60_000], ['pull', 55_000], ['shell', 10_000], ['wait-for-device', 20_000], // 55 s used, then all 75
      ]);
      expect(got.summary).toMatch(/device offline; then no time was left \(75 s for all of it\)/);
      expect(got.read.folder).toBe(path.relative(s.root, s.host));
    });

    // review 2 of #259, finding 5
    it('starts no pull without time, whatever took it since the wait', async () => {
      const s = lost({ intactTakes: 75_000 });
      const got = await s.read({ ...FAST, totalMs: 75_000 });
      expect(s.asked()).toEqual(['wait-for-device']);
      expect(got.summary).toMatch(/no time was left \(75 s for all of it\)/);
    });

    it('takes no copy without time: the clock is looked at last of all', async () => {
      let looks = 0;
      const counted = lost({});
      vi.spyOn(performance, 'now').mockImplementation(() => (looks += 1, now));
      expect((await counted.read()).note).not.toBeNull();
      const all = looks;
      looks = 0;
      vi.spyOn(performance, 'now').mockImplementation(() => (looks += 1) < all ? now : now + 1e9);
      const s = lost({});
      const got = await s.read();
      expect(got.read.folder).toBe(path.relative(s.root, s.host));
      expect(got.summary).toMatch(/the copy from emulator-5554 was read, and no time was left to judge it/);
    });

    it('starts no reading of a second copy without time', async () => {
      const late = lost({ takes: { pull: 75_000 } });
      const none = await late.read({ ...FAST, totalMs: 75_000 });
      expect(none.summary).toMatch(/no time was left/);
      expect(none.read.folder).toBe(path.relative(late.root, late.host));
    });

    it('ends the reading of a second copy with it, and does not judge that copy', async () => {
      const slow = lost({});
      slow.afterPull(1, () => vi.spyOn(performance, 'now').mockImplementation(() => (now += 5_000))); // each look at the clock comes 5 s later
      const got = await slow.read({ ...FAST, totalMs: 75_000 });
      expect(got.read.folder).toBe(path.relative(slow.root, slow.host));
      expect(got.summary).toMatch(/the copy from emulator-5554 was not read to its end; then no time was left/);
      expect(slow.asked()).toEqual(['wait-for-device', 'pull']);
    });

    it('is over once a copy is judged: what the check reads of it later is not bounded by it', async () => {
      const { budget, note } = await lost({}).read({ ...FAST, totalMs: 75_000 });
      expect(note).not.toBeNull();
      now += 1e9;
      expect(budget.allowance()).toBeGreaterThan(0);
      expect(budget.entry()).toBe(true);
    });
  });
});
