import { adbCommand } from '../../src/adapters/android/emulator.js';
import { runProcess, type Runner } from '../../src/adapters/android/exec.js';

const SAID = 500; // characters of each answer an error shows: its end

/**
 * Has the device refuse the settings that Google sends it over the network, until it starts again, and reads back that it
 * does; throws when it does not. A new emulator gets them minutes after its start, in the middle of the tests, and its launcher
 * then starts its activity again. When that falls between two activities of the tests, Android 15 can leave the layer that
 * holds every app transparent: no app is visible to the input system then, and none gets the focus (issue #244).
 */
export async function keepRemoteSettingsOut({ run = runProcess, env = process.env }: { run?: Runner; env?: NodeJS.ProcessEnv } = {}): Promise<void> {
  const serial = env['ANDROID_SERIAL'];
  const config = (...args: string[]) =>
    run(adbCommand(env), [...(serial ? ['-s', serial] : []), 'shell', 'device_config', ...args], { cwd: import.meta.dirname, timeoutMs: 15_000, env });
  const set = await config('set_sync_disabled_for_tests', 'until_reboot');
  const read = await config('get_sync_disabled_for_tests');
  const mode = read.stdout.trim();
  if (read.cut.includes('stdout')) throw new Error('it cannot be told whether the device took `device_config set_sync_disabled_for_tests until_reboot`: its answer was cut');
  if (mode === 'until_reboot') return;
  const said = [set, read].map((r) => (r.timedOut ? 'no answer in time' : r.stderr.trim().slice(-SAID))).filter((s) => s !== '').join('; ');
  throw new Error(`the device did not take \`device_config set_sync_disabled_for_tests until_reboot\`: it reads back "${mode.slice(-SAID)}"${said ? ` (${said})` : ''}`);
}
