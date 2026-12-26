import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ADDITIONAL_OUTPUT,
  adbCommand,
  chooseEmulator,
  collectEmulatorResults,
  hasOnlineDevice,
  isEmulatorSerial,
  parseAdbDevices,
} from '../../../src/adapters/android/emulator.js';
import type { ProcessResult, Runner } from '../../../src/adapters/android/exec.js';
import { resultFile, unitKey } from '../../../src/adapters/android/render-results.js';
import { tempDir } from '../../helpers/temp.js';

const ADB = path.resolve(import.meta.dirname, '../../fixtures/android/rendered/adb');
const stdout = (name: string) => readFileSync(path.join(ADB, name), 'utf8');
const ok = (out: string): ProcessResult => ({ code: 0, stdout: out, stderr: '', timedOut: false, cut: [] });

function fakeAdb(devices: string, sdk: Record<string, string> = {}, stderr = '') {
  const calls: { cmd: string; args: string[]; env?: NodeJS.ProcessEnv }[] = [];
  const run: Runner = async (cmd, args, opts) => {
    calls.push({ cmd, args, env: opts.env });
    if (args[0] === 'devices') return { ...ok(devices), stderr };
    if (args[0] === '-s' && args[2] === 'shell') return ok(`${sdk[args[1]!] ?? '35'}\n`); // test input: getprop prints the value and a newline
    throw new Error(`unexpected call ${cmd} ${args.join(' ')}`);
  };
  return { run, calls };
}

describe('adb', () => {
  it('parses the short listing', () => {
    expect(parseAdbDevices(stdout('devices-none.stdout'))).toEqual([]);
    expect(parseAdbDevices(stdout('devices-offline.stdout'))).toEqual([
      { serial: 'emulator-5554', state: 'offline' },
      { serial: 'R58M123ABC', state: 'unauthorized' },
    ]);
  });

  it('finds adb in the SDK the environment names, else on PATH', () => {
    expect(adbCommand({ ANDROID_HOME: '/sdk' }, 'darwin')).toBe('/sdk/platform-tools/adb');
    expect(adbCommand({ ANDROID_SDK_ROOT: '/sdk' }, 'linux')).toBe('/sdk/platform-tools/adb');
    expect(adbCommand({ ANDROID_HOME: 'C:\\sdk' }, 'win32')).toBe('C:\\sdk\\platform-tools\\adb.exe');
    expect(adbCommand({}, 'linux')).toBe('adb');
  });

  it('hasOnlineDevice: a line in state device', async () => {
    expect(await hasOnlineDevice(fakeAdb(stdout('devices-emulator.stdout')).run, {}, '.')).toBe(true);
    expect(await hasOnlineDevice(fakeAdb(stdout('devices-offline.stdout')).run, {}, '.')).toBe(false);
    expect(await hasOnlineDevice(fakeAdb(stdout('devices-none.stdout')).run, {}, '.')).toBe(false);
  });

  it('chooses the one online API 35 emulator and never starts one', async () => {
    const adb = fakeAdb(stdout('devices-emulator.stdout'));
    expect(await chooseEmulator(adb.run, { ANDROID_HOME: '/sdk' }, '.', 1000)).toEqual({ kind: 'device', serial: 'emulator-5554', serverStarted: null });
    expect(adb.calls.map((c) => [c.cmd, ...c.args])).toEqual([
      ['/sdk/platform-tools/adb', 'devices'],
      ['/sdk/platform-tools/adb', '-s', 'emulator-5554', 'shell', 'getprop', 'ro.build.version.sdk'],
    ]);
  });

  it('no device, two devices, or the wrong API level: none, with what to do', async () => {
    const none = await chooseEmulator(fakeAdb(stdout('devices-offline.stdout')).run, {}, '.', 1000);
    expect(none).toMatchObject({ kind: 'none', detail: expect.stringMatching(/no device is online.*emulator-5554 offline.*boot the API 35 emulator/s) });
    const two = await chooseEmulator(fakeAdb(stdout('devices-two.stdout')).run, {}, '.', 1000);
    expect(two).toMatchObject({ kind: 'none', detail: expect.stringMatching(/emulator-5554, emulator-5556.*ANDROID_SERIAL/) });
    const picked = await chooseEmulator(fakeAdb(stdout('devices-two.stdout')).run, { ANDROID_SERIAL: 'emulator-5556' }, '.', 1000);
    expect(picked).toEqual({ kind: 'device', serial: 'emulator-5556', serverStarted: null });
    const old = await chooseEmulator(fakeAdb(stdout('devices-emulator.stdout'), { 'emulator-5554': '34' }).run, {}, '.', 1000);
    expect(old).toMatchObject({ kind: 'none', detail: expect.stringMatching(/API 34.*API 35/) });
  });

  it('a physical device at API 35 is not an emulator: not-run, and no getprop is asked (R10)', async () => {
    const adb = fakeAdb(stdout('devices-physical.stdout'), { R58M123ABC: '35' });
    const got = await chooseEmulator(adb.run, {}, '.', 1000);
    expect(got).toMatchObject({ kind: 'not-emulator', detail: expect.stringMatching(/R58M123ABC is not an emulator.*emulator-<port>.*API 35 emulator/s) });
    expect(adb.calls).toHaveLength(1);
    expect(isEmulatorSerial('emulator-5554')).toBe(true);
    for (const s of ['R58M123ABC', '192.168.1.5:5555', 'emulator-', 'emulator-55a4', 'xemulator-5554']) expect(isEmulatorSerial(s)).toBe(false);
  });

  it('when adb devices started the adb server, the choice says so and that it is left running (R16)', async () => {
    const started = stdout('devices-server-started.stderr'); // the real stderr of a call that started it
    const found = await chooseEmulator(fakeAdb(stdout('devices-emulator.stdout'), {}, started).run, {}, '.', 1000);
    expect(found).toMatchObject({ kind: 'device', serial: 'emulator-5554', serverStarted: expect.stringMatching(/started the adb server.*left running.*set-up/s) });
    const none = await chooseEmulator(fakeAdb(stdout('devices-none.stdout'), {}, started).run, {}, '.', 1000);
    expect(none).toMatchObject({ kind: 'none', detail: expect.stringMatching(/no device is online/), serverStarted: expect.stringMatching(/started the adb server.*left running/s) });
    expect((none as { detail: string }).detail).not.toMatch(/started the adb server/); // said beside the answer, once (Q14)
    const quiet = await chooseEmulator(fakeAdb(stdout('devices-emulator.stdout')).run, {}, '.', 1000);
    expect(quiet).toEqual({ kind: 'device', serial: 'emulator-5554', serverStarted: null });
  });

  it('a list or an API level that was cut is not read (issue #107)', async () => {
    const real = fakeAdb(stdout('devices-emulator.stdout')).run;
    const cutAt = (what: string, stream: 'stdout' | 'stderr'): Runner => async (cmd, args, opts) => ({ ...(await real(cmd, args, opts)), cut: args.includes(what) ? [stream] : [] });
    expect(await hasOnlineDevice(cutAt('devices', 'stdout'), {}, '.')).toBe(false);
    expect(await chooseEmulator(cutAt('devices', 'stdout'), {}, '.', 1000)).toMatchObject({ kind: 'none', detail: expect.stringMatching(/adb devices printed more than the 16 MiB izzy-ds keeps/) });
    expect(await chooseEmulator(cutAt('getprop', 'stdout'), {}, '.', 1000)).toMatchObject({ kind: 'none', detail: expect.stringMatching(/getprop printed more than the 16 MiB izzy-ds keeps/) });
    // what it says beside its answer may be cut
    expect(await hasOnlineDevice(cutAt('devices', 'stderr'), {}, '.')).toBe(true);
    expect(await chooseEmulator(cutAt('devices', 'stderr'), {}, '.', 1000)).toMatchObject({ kind: 'device' });
  });

  it('a stderr that was cut does not say that adb started its server (review 1 of #279, ruling 10)', async () => {
    const real = fakeAdb(stdout('devices-emulator.stdout'), {}, 'half a line\n* daemon started successfully\n').run;
    const cut: Runner = async (...a) => ({ ...(await real(...a)), cut: ['stderr'] });
    expect(await chooseEmulator(cut, {}, '.', 1000)).toEqual({ kind: 'device', serial: 'emulator-5554', serverStarted: null });
  });

  it('adb failing is none, with its output', async () => {
    const run: Runner = async () => ({ code: null, stdout: '', stderr: 'spawn adb ENOENT', timedOut: false, cut: [] });
    expect(await chooseEmulator(run, {}, '.', 1000)).toMatchObject({ kind: 'none', detail: expect.stringMatching(/ENOENT/) });
  });
});

describe('collectEmulatorResults', () => {
  const put = (root: string, rel: string, value: unknown) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), JSON.stringify(value));
  };
  const device = `app/build/${ADDITIONAL_OUTPUT}/debugAndroidTest/connected/emulator-5554`;
  // test input
  const res = (run: string) => ({
    version: 1, run, engine: 'emulator', component: 'Button', state: 'default', matrixKey: 'izzy.dark.ltr.default.en',
    screenshot: null, a11y: [], a11yCompleted: true, a11yChecksRun: 12, pseudoApplied: null, error: null,
  });

  it("reads only this run's folder; an earlier run's folder beside it is never read", async () => {
    const root = tempDir('izzy-emu-');
    put(root, `${device}/izzy-ds/e1/${resultFile('Button', 'default', 'izzy.dark.ltr.default.en')}`, res('e1'));
    put(root, `${device}/izzy-ds/e1/planned-u.json`, { version: 1, run: 'e1', engine: 'emulator', planned: [{ component: 'Button', state: 'default', matrixKey: 'izzy.dark.ltr.default.en' }] });
    put(root, `${device}/izzy-ds/e2/${resultFile('Button', 'default', 'izzy.dark.ltr.default.en')}`, res('e2'));
    const got = await collectEmulatorResults(root, 'app/build', 'debug', 'e2');
    expect(got.results.get(unitKey('Button', 'default', 'izzy.dark.ltr.default.en'))?.run).toBe('e2');
    expect(got.planned).toBeNull();
    expect(got.folder).toBe(`${device}/izzy-ds/e2`);
  });

  it('no folder for this run: nothing written', async () => {
    const root = tempDir('izzy-emu-');
    put(root, `${device}/izzy-ds/e1/x.json`, res('e1'));
    const got = await collectEmulatorResults(root, 'app/build', 'debug', 'e2');
    expect(got.written).toBe(false);
    expect(got.results.size).toBe(0);
  });
});

describe('collectEmulatorResults reads only the chosen variant and one device folder (R06)', () => {
  // test input: the connected run's files of run r1, laid out as AGP pulls TestStorage output
  const conn = (variant: string, device: string) => `app/build/${ADDITIONAL_OUTPUT}/${variant}AndroidTest/connected/${device}/izzy-ds/r1`;
  const res = { version: 1, run: 'r1', engine: 'emulator', component: 'Button', state: 'default', matrixKey: 'k', screenshot: null, a11y: [], a11yCompleted: true, a11yChecksRun: 3, pseudoApplied: null, error: null };
  const plan = { version: 1, run: 'r1', engine: 'emulator', planned: [{ component: 'Button', state: 'default', matrixKey: 'k' }] };
  const put = (root: string, rel: string, v: unknown) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), JSON.stringify(v));
  };

  it('another variant holding this run id is never read', async () => {
    const root = tempDir('izzy-emu-');
    put(root, `${conn('release', 'Pixel_API_35')}/planned-1.json`, plan);
    put(root, `${conn('release', 'Pixel_API_35')}/${resultFile('Button', 'default', 'k')}`, res);
    const read = await collectEmulatorResults(root, 'app/build', 'debug', 'r1');
    expect(read.folder).toBeNull();
    expect(read.results.size).toBe(0);
    expect(read.planned).toBeNull();
  });

  it('two device folders holding this run are a run problem, and neither is read', async () => {
    const root = tempDir('izzy-emu-');
    for (const d of ['Pixel_API_35', 'Other_API_35']) {
      put(root, `${conn('debug', d)}/planned-1.json`, plan);
      put(root, `${conn('debug', d)}/${resultFile('Button', 'default', 'k')}`, res);
    }
    const read = await collectEmulatorResults(root, 'app/build', 'debug', 'r1');
    expect(read.folder).toBeNull();
    expect(read.results.size).toBe(0);
    expect(read.problems.join('\n')).toMatch(/2 device folders/);
  });

  it("the one device folder's own plan and results are read", async () => {
    const root = tempDir('izzy-emu-');
    put(root, `${conn('debug', 'Pixel_API_35')}/planned-1.json`, plan);
    put(root, `${conn('debug', 'Pixel_API_35')}/${resultFile('Button', 'default', 'k')}`, res);
    const read = await collectEmulatorResults(root, 'app/build', 'debug', 'r1');
    expect(read.folder).toBe(conn('debug', 'Pixel_API_35'));
    expect(read.results.has(unitKey('Button', 'default', 'k'))).toBe(true);
    expect(read.planned?.has(unitKey('Button', 'default', 'k'))).toBe(true);
  });
});
