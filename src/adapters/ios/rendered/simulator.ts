// The pinned simulator (Plan 5 Task 8, step 5). The device is shared with whatever else runs on the Mac, so this run
// boots it only when simctl says it is not booted, and shuts down only a device this run booted. Nothing here creates,
// erases or deletes a device.
import { z } from 'zod';
import { withHint } from '../../../check/hints.js';
import type { Exec, ExecResult } from '../exec.js';
import { IosToolError } from '../toolchain.js';
import { errorText, succeeded } from './tool.js';

export interface Simulator { udid: string; state: string } // state as simctl reports it, e.g. 'Booted', 'Shutdown'

export const XCRUN = '/usr/bin/xcrun';
const LIST_TIMEOUT_MS = 60_000;
const BOOT_TIMEOUT_MS = 10 * 60_000;
// `simctl boot` on a device another process booted (recorded on Xcode 27.0): exit 149 with this text on stderr.
const ALREADY_BOOTED = /Unable to boot device in current state: Booted/;
const BOOT_REFUSED = 149;
// The runtime's key in `simctl list devices --json`: 'iOS 27.0' → 'com.apple.CoreSimulator.SimRuntime.iOS-27-0'
// (recorded on Xcode 27.0).
const runtimeKey = (runtime: string) => `com.apple.CoreSimulator.SimRuntime.${runtime.replace(/[ .]/g, '-')}`;

const listSchema = z.object({
  devices: z.record(z.string(), z.array(z.object({ udid: z.string(), name: z.string(), state: z.string(), isAvailable: z.boolean().optional() }))),
});
// A record is used only when it is available and its udid is a UUID (review D13): any other value never reaches a command.
// An available device with another udid is one simctl lists and izzy-ds can't use: an error, not an absent device (#208).
const UUID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;

const ended = (r: ExecResult) => (r.timedOut ? 'timed out' : r.overflowed ? 'printed more output than izzy-ds keeps' : r.signal !== null ? `was ended by ${r.signal}` : `exited ${r.code}`);
const said = (r: ExecResult) => (r.stderr.trim() === '' ? '' : `: ${r.stderr.trim().split('\n').slice(-3).join(' ')}`);

/** simctl answered, and the device or its runtime is not on this Mac. */
export class NoSimulatorError extends IosToolError {
  constructor(message: string) {
    super('simulator', message);
  }
}

/** The one available `device` on `runtime`, from `xcrun simctl list devices available --json`. */
export async function findSimulator(device: string, runtime: string, env: Record<string, string>, exec: Exec): Promise<Simulator> {
  const r = await exec(XCRUN, ['simctl', 'list', 'devices', 'available', '--json'], { cwd: '/', env, timeoutMs: LIST_TIMEOUT_MS });
  if (!succeeded(r)) throw new IosToolError('simulator', `xcrun simctl list ${ended(r)}${said(r)}`);
  let doc: z.infer<typeof listSchema>;
  try {
    doc = listSchema.parse(JSON.parse(r.stdout));
  } catch {
    throw new IosToolError('simulator', 'xcrun simctl list printed something other than its device list');
  }
  const found = (doc.devices[runtimeKey(runtime)] ?? []).filter((d) => d.name === device && d.isAvailable === true);
  const broken = found.find((d) => !UUID.test(d.udid));
  if (broken !== undefined) {
    throw new IosToolError('simulator', `xcrun simctl list gives the available simulator "${device}" on ${runtime} the udid ${JSON.stringify(broken.udid.slice(0, 80))}, which is not a UUID, so izzy-ds can't use it`);
  }
  if (found.length === 0) {
    throw new NoSimulatorError(`no available simulator "${device}" on ${runtime}: install the ${runtime} runtime and that device in Xcode, or set platforms.ios.options.simulator`);
  }
  if (found.length > 1) throw new IosToolError('simulator', `${found.length} available simulators are named "${device}" on ${runtime}: keep one, so izzy-ds knows which to use`);
  return { udid: found[0]!.udid, state: found[0]!.state };
}

/** Shuts `udid` down; null when done, else what went wrong. */
export async function shutdownSimulator(udid: string, env: Record<string, string>, exec: Exec): Promise<string | null> {
  const r = await exec(XCRUN, ['simctl', 'shutdown', udid], { cwd: '/', env, timeoutMs: BOOT_TIMEOUT_MS });
  return succeeded(r) ? null : `xcrun simctl shutdown ${ended(r)}${said(r)}`;
}

/**
 * Boots the device unless simctl already reports it Booted; true when this run booted it. A device someone else boots
 * between the list and the boot makes `simctl boot` refuse (already booted): that is false, so it is never shut down
 * here. Then waits until the device has finished booting.
 */
export async function bootIfNeeded(sim: Simulator, env: Record<string, string>, exec: Exec): Promise<boolean> {
  if (sim.state === 'Booted') return false;
  const boot = await exec(XCRUN, ['simctl', 'boot', sim.udid], { cwd: '/', env, timeoutMs: BOOT_TIMEOUT_MS });
  const booted = succeeded(boot);
  // Only simctl's own "already booted" refusal means another process booted it; any other failure is reported in
  // simctl's words (the device shutting down, a missing runtime, …), never guessed at.
  if (!booted && !(boot.code === BOOT_REFUSED && !boot.overflowed && !boot.timedOut && ALREADY_BOOTED.test(boot.stderr))) throw new IosToolError('run', `xcrun simctl boot ${ended(boot)}${said(boot)}`);
  // From here a device this run booted is shut down on every path: a failed or timed-out wait, or a thrown error.
  let problem: string;
  try {
    const wait = await exec(XCRUN, ['simctl', 'bootstatus', sim.udid], { cwd: '/', env, timeoutMs: BOOT_TIMEOUT_MS });
    if (succeeded(wait)) return booted;
    problem = `xcrun simctl bootstatus ${ended(wait)}${said(wait)}`;
  } catch (err) {
    problem = `xcrun simctl bootstatus could not run: ${errorText(err)}`;
  }
  const off = booted ? await shutdownSimulator(sim.udid, env, exec).catch((err: unknown) => `xcrun simctl shutdown could not run: ${errorText(err)}`) : null;
  throw new IosToolError('simulator', withHint(problem, off === null ? '' : `then ${off}`));
}
