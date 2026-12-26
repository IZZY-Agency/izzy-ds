// The emulator side of the rendered stage (Plan 6 Task 9). izzy-ds never starts, creates or stops a device: in CI the
// workflow boots the pinned API 35 emulator (ReactiveCircus/android-emulator-runner) before `check` runs; this module
// only decides which online device the connected run uses, through `adb` run by the injected Runner, and reads what
// the run left in AGP's additional test output.
//
// Formats relied on (evidence in the Task 9 ledger):
// - `adb devices` prints a header line, then `<serial>\t<state>\n` per transport (append_transport in
//   packages/modules/adb/transport.cpp); an online device's state is `device`.
// - `adb -s <serial> shell getprop ro.build.version.sdk` prints the API level and a newline (to be proven by Task 20's
//   spike on a device; a CRLF is tolerated).
// - An emulator's serial is `emulator-<port>` (adb's docs/dev/services.md, `<host-prefix>:get-serialno`: "emulator
//   serial numbers are of the form \"emulator-5554\""; client/console.cpp, adb_get_emulator_console_port, tells an
//   emulator by `sscanf(serial, "emulator-%d")`). No device property is used: none is documented to tell one apart.
// - When no adb server runs, `adb devices` starts one and prints `* daemon not running; starting now at <socket>` and
//   `* daemon started successfully` on stderr (__adb_check_server_version in client/adb_client.cpp; the real capture
//   is test/fixtures/android/rendered/adb/devices-server-started.stderr). izzy-ds never stops a server: another tool
//   may share it. CI starts it in its set-up (`adb start-server`).
// - AGP honours ANDROID_SERIAL (a comma-separated list since AGP 8) to pick the devices a connected run uses.
// - `TestStorage` files land under `<module>/build/outputs/connected_android_test_additional_output/<variant>AndroidTest/
//   connected/<device>/` with their subfolders kept (to be proven by Task 20's spike).
import type { Dirent } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { resolveInside } from '../../core/safe-fs.js';
import { KEPT, type Runner } from './exec.js';
import { ReadBudget, emptyRead, readRunFolder, type RunFolderRead } from './render-results.js';

/** Where AGP puts the files a connected test wrote through TestStorage, under the module's build folder. */
export const ADDITIONAL_OUTPUT = 'outputs/connected_android_test_additional_output';
/** The API level the rendered checks are faithful on (Global Constraints: the API 35 emulator). */
export const EMULATOR_API = '35';

const ADB_TIMEOUT_MS = 60_000;

/** adb from the SDK that ANDROID_HOME (else ANDROID_SDK_ROOT) names, else `adb` on PATH. */
export function adbCommand(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string {
  const sdk = env['ANDROID_HOME'] || env['ANDROID_SDK_ROOT'];
  const exe = platform === 'win32' ? 'adb.exe' : 'adb';
  if (sdk === undefined || sdk === '') return 'adb';
  return (platform === 'win32' ? path.win32 : path.posix).join(sdk, 'platform-tools', exe);
}

export interface AdbDevice {
  serial: string;
  state: string;
}

/** The short listing of `adb devices`: every `<serial>\t<state>` line. */
export function parseAdbDevices(stdout: string): AdbDevice[] {
  const out: AdbDevice[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^([^\t]+)\t(\S+)$/.exec(line);
    if (m !== null) out.push({ serial: m[1]!, state: m[2]! });
  }
  return out;
}

const tail = (s: string, n = 10) => s.trim().split(/\r?\n/).slice(-n).join('\n');

/** `adb devices` lists a device in state `device`. */
export async function hasOnlineDevice(run: Runner, env: NodeJS.ProcessEnv, cwd: string): Promise<boolean> {
  const r = await run(adbCommand(env), ['devices'], { cwd, timeoutMs: ADB_TIMEOUT_MS, env });
  return r.code === 0 && !r.cut.includes('stdout') && parseAdbDevices(r.stdout).some((d) => d.state === 'device');
}

/** Whatever the choice, `serverStarted` is the note to show once when `adb devices` started the server, else null. */
export type EmulatorChoice = { serverStarted: string | null } & (
  | { kind: 'device'; serial: string }
  | { kind: 'none'; detail: string } // no device to use: an error
  | { kind: 'not-emulator'; detail: string } // the one online device is not an emulator: not-run
);

/** Whether `serial` names an emulator: `emulator-<port>`, as adb names one (see the formats above). */
export const isEmulatorSerial = (serial: string): boolean => /^emulator-[0-9]+$/.test(serial);

const SERVER_STARTED = /^\* daemon started successfully\r?$/m;
const startedNote = (adb: string) =>
  `${adb} devices started the adb server, and it is left running (another tool may share it): start it in CI's set-up (adb start-server) before izzy-ds check`;

const BOOT = 'boot the API 35 emulator before izzy-ds check runs (in GitHub Actions: ReactiveCircus/android-emulator-runner); izzy-ds never starts one';

/**
 * The one online device the connected run will use: ANDROID_SERIAL narrows the online ones (it may list several);
 * exactly one must remain, and it must run API 35. Never starts or creates a device.
 */
export async function chooseEmulator(run: Runner, env: NodeJS.ProcessEnv, cwd: string, timeoutMs: number = ADB_TIMEOUT_MS): Promise<EmulatorChoice> {
  const adb = adbCommand(env);
  const listed = await run(adb, ['devices'], { cwd, timeoutMs, env });
  const serverStarted = !listed.cut.includes('stderr') && SERVER_STARTED.test(listed.stderr) ? startedNote(adb) : null;
  const none = (detail: string): EmulatorChoice => ({ kind: 'none', detail, serverStarted });
  if (listed.code !== 0) {
    return { kind: 'none', serverStarted, detail: `${adb} devices failed (${listed.timedOut ? 'timed out' : `exit ${listed.code ?? 'none'}`}): ${tail(listed.stderr || listed.stdout)}; install the Android SDK platform-tools and set ANDROID_HOME` };
  }
  if (listed.cut.includes('stdout')) return none(`${adb} devices printed more than ${KEPT}, so its list of devices is not read; run it by hand to see what it prints`);
  const devices = parseAdbDevices(listed.stdout);
  const wanted = (env['ANDROID_SERIAL'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const online = devices.filter((d) => d.state === 'device' && (wanted.length === 0 || wanted.includes(d.serial)));
  if (online.length === 0) {
    const seen = devices.length === 0 ? 'adb lists no device' : `adb lists ${devices.map((d) => `${d.serial} ${d.state}`).join(', ')}`;
    const narrowed = wanted.length > 0 ? ` (ANDROID_SERIAL=${wanted.join(',')})` : '';
    return none(`no device is online for the accessibility run${narrowed}: ${seen}; ${BOOT}`);
  }
  if (online.length > 1) {
    return none(`${online.length} devices are online (${online.map((d) => d.serial).join(', ')}); set ANDROID_SERIAL to the API 35 emulator's serial`);
  }
  const serial = online[0]!.serial;
  if (!isEmulatorSerial(serial)) {
    return { kind: 'not-emulator', serverStarted, detail: `${serial} is not an emulator (adb names an emulator emulator-<port>); the accessibility checks are faithful only on the API ${EMULATOR_API} emulator; ${BOOT}` };
  }
  const api = await run(adb, ['-s', serial, 'shell', 'getprop', 'ro.build.version.sdk'], { cwd, timeoutMs, env });
  const level = api.stdout.trim();
  if (api.code !== 0) return none(`${adb} -s ${serial} shell getprop failed: ${tail(api.stderr || api.stdout)}`);
  if (api.cut.includes('stdout')) return none(`${adb} -s ${serial} shell getprop printed more than ${KEPT}, so the device's API level is not read; run it by hand to see what it prints`);
  if (level !== EMULATOR_API) {
    return none(`${serial} runs API ${level || '(none reported)'}; the accessibility checks are faithful only on the API ${EMULATOR_API} emulator; ${BOOT}`);
  }
  return { kind: 'device', serial, serverStarted };
}

export interface EmulatorRead extends RunFolderRead {
  folder: string | null; // the repo-relative run folder read; null when none (or more than one) held this run
}

/**
 * The emulator run's files: `<buildDir>/ADDITIONAL_OUTPUT/<variant>AndroidTest/connected/<device>/izzy-ds/<runId>/`,
 * for the selected variant only. AGP names the `<device>` folder after the device, not its serial (AGP 9.4.1, read from
 * its classes: UtpTestRunner makes it `FileUtils.sanitizeFileName(DeviceConnector.getName())`, "device" when that is
 * blank; ConnectedDevice.getName() is `<avd name>(AVD) - <ro.build.version.release>` for an emulator, its serial only
 * when the AVD name is unknown, and `<ro.product.model> - <release>` for a device), so the device the
 * stage chose is found as the one folder that holds this run: ANDROID_SERIAL limits the connected run to that device,
 * and the run id is fresh. More than one folder holding it is a problem for the run, and none of them is read.
 * `buildDir` is repo-relative, taken from the kit's run record (module.json).
 */
export async function collectEmulatorResults(
  root: string,
  buildDir: string,
  variant: string,
  runId: string,
  budget: ReadBudget = new ReadBudget(),
): Promise<EmulatorRead> {
  const base = path.posix.join(buildDir, ADDITIONAL_OUTPUT, `${variant}AndroidTest`, 'connected');
  const none: EmulatorRead = { ...emptyRead(), folder: null };
  let devices: Dirent[];
  try {
    devices = await readdir(await resolveInside(root, base), { withFileTypes: true });
  } catch {
    return none; // no output folder: the run wrote nothing
  }
  const holding: string[] = [];
  for (const d of devices.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (!d.isDirectory()) continue; // a link is never followed
    const runDir = `${base}/${d.name}/izzy-ds/${runId}`;
    try {
      const izzy = await lstat(path.join(root, base, d.name, 'izzy-ds'));
      const st = await lstat(path.join(root, runDir));
      if (izzy.isDirectory() && st.isDirectory()) holding.push(runDir);
    } catch {
      // nothing of this run on that device
    }
  }
  if (holding.length === 0) return none;
  if (holding.length > 1) {
    return { ...none, problems: [`${holding.length} device folders hold run "${runId}" (${holding.join(', ')}); the connected run must use the one device the stage chose (ANDROID_SERIAL), so none is read`] };
  }
  const folder = holding[0]!;
  return { ...(await readRunFolder(root, folder, runId, 'emulator', budget)), folder };
}
