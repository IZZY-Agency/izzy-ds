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
// - AGP honours ANDROID_SERIAL (a comma-separated list since AGP 8) to pick the devices a connected run uses.
// - `TestStorage` files land under `<module>/build/outputs/connected_android_test_additional_output/<variant>AndroidTest/
//   connected/<device>/` with their subfolders kept (to be proven by Task 20's spike).
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { resolveInside } from '../../core/safe-fs.js';
import type { Runner } from './exec.js';
import { emptyRead, readRunFolder, type RunFolderRead } from './render-results.js';

/** Where AGP puts the files a connected test wrote through TestStorage, under the module folder. */
export const ADDITIONAL_OUTPUT = 'build/outputs/connected_android_test_additional_output';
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
  return r.code === 0 && parseAdbDevices(r.stdout).some((d) => d.state === 'device');
}

export type EmulatorChoice = { kind: 'device'; serial: string } | { kind: 'none'; detail: string };

const BOOT = 'boot the API 35 emulator before izzy-ds check runs (in GitHub Actions: ReactiveCircus/android-emulator-runner); izzy-ds never starts one';

/**
 * The one online device the connected run will use: ANDROID_SERIAL narrows the online ones (it may list several);
 * exactly one must remain, and it must run API 35. Never starts or creates a device.
 */
export async function chooseEmulator(run: Runner, env: NodeJS.ProcessEnv, cwd: string, timeoutMs: number = ADB_TIMEOUT_MS): Promise<EmulatorChoice> {
  const adb = adbCommand(env);
  const listed = await run(adb, ['devices'], { cwd, timeoutMs, env });
  if (listed.code !== 0) {
    return { kind: 'none', detail: `${adb} devices failed (${listed.timedOut ? 'timed out' : `exit ${listed.code ?? 'none'}`}): ${tail(listed.stderr || listed.stdout)}; install the Android SDK platform-tools and set ANDROID_HOME` };
  }
  const devices = parseAdbDevices(listed.stdout);
  const wanted = (env['ANDROID_SERIAL'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const online = devices.filter((d) => d.state === 'device' && (wanted.length === 0 || wanted.includes(d.serial)));
  if (online.length === 0) {
    const seen = devices.length === 0 ? 'adb lists no device' : `adb lists ${devices.map((d) => `${d.serial} ${d.state}`).join(', ')}`;
    const narrowed = wanted.length > 0 ? ` (ANDROID_SERIAL=${wanted.join(',')})` : '';
    return { kind: 'none', detail: `no device is online for the accessibility run${narrowed}: ${seen}; ${BOOT}` };
  }
  if (online.length > 1) {
    return { kind: 'none', detail: `${online.length} devices are online (${online.map((d) => d.serial).join(', ')}); set ANDROID_SERIAL to the API 35 emulator's serial` };
  }
  const serial = online[0]!.serial;
  const api = await run(adb, ['-s', serial, 'shell', 'getprop', 'ro.build.version.sdk'], { cwd, timeoutMs, env });
  const level = api.stdout.trim();
  if (api.code !== 0) return { kind: 'none', detail: `${adb} -s ${serial} shell getprop failed: ${tail(api.stderr || api.stdout)}` };
  if (level !== EMULATOR_API) {
    return { kind: 'none', detail: `${serial} runs API ${level || '(none reported)'}; the accessibility checks are faithful only on the API ${EMULATOR_API} emulator; ${BOOT}` };
  }
  return { kind: 'device', serial };
}

export interface EmulatorRead extends RunFolderRead {
  folders: string[]; // repo-relative run folders read (one per device)
  origin: Map<string, string>; // unitKey → the folder its result came from (its screenshot path is relative to it)
}

const MAX_DEPTH = 6;

/**
 * The emulator run's files: every `izzy-ds/<runId>/` folder under `<moduleDir>/ADDITIONAL_OUTPUT` (one per device),
 * merged. Folders of other runs beside it are never read. A unit answered by two folders is an error for it.
 */
export async function collectEmulatorResults(moduleDir: string, root: string, runId: string): Promise<EmulatorRead> {
  const base = path.posix.join(moduleDir, ADDITIONAL_OUTPUT);
  const folders: string[] = [];
  const find = async (rel: string, depth: number): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(await resolveInside(root, rel), { withFileTypes: true });
    } catch {
      return; // no output folder (the run wrote nothing), or one that can't be listed: nothing of this run in it
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!e.isDirectory()) continue; // a link is never followed
      const child = `${rel}/${e.name}`;
      if (e.name === 'izzy-ds') {
        const runDir = `${child}/${runId}`;
        try {
          const inside = await readdir(await resolveInside(root, child), { withFileTypes: true });
          if (inside.some((d) => d.name === runId && d.isDirectory())) folders.push(runDir);
        } catch {
          // unreadable: nothing of this run
        }
      } else if (depth < MAX_DEPTH) {
        await find(child, depth + 1);
      }
    }
  };
  await find(base, 0);

  const from = new Map<string, string>();
  const merged: EmulatorRead = { ...emptyRead(), folders, origin: from };
  for (const folder of folders) {
    const read = await readRunFolder(root, folder, runId, 'emulator');
    merged.written ||= read.written;
    merged.problems.push(...read.problems.map((p) => `${folder}: ${p}`));
    for (const [k, v] of read.unitProblems) merged.unitProblems.set(k, [...(merged.unitProblems.get(k) ?? []), ...v.map((p) => `${folder}: ${p}`)]);
    for (const [k, r] of read.results) {
      const other = from.get(k);
      if (other !== undefined) {
        merged.unitProblems.set(k, [...(merged.unitProblems.get(k) ?? []), `two results for one unit: from ${other} and ${folder}`]);
        merged.results.delete(k);
        continue;
      }
      from.set(k, folder);
      merged.results.set(k, r);
    }
    if (read.planned !== null) merged.planned = new Set([...(merged.planned ?? []), ...read.planned]);
    if (read.gallery !== null) merged.gallery = new Set([...(merged.gallery ?? []), ...read.gallery]);
  }
  // a unit seen twice stays out even if a third folder answered it again
  for (const [k, problems] of merged.unitProblems) {
    if (problems.some((p) => p.startsWith('two results'))) {
      merged.results.delete(k);
      from.delete(k);
    }
  }
  return merged;
}

