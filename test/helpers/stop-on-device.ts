import { adbCommand } from '../../src/adapters/android/emulator.js';
import { runProcess, type Runner } from '../../src/adapters/android/exec.js';

const QUIET_CHECKS = 3;

/**
 * Stops [packages] on the device a timed-out connected test ran on, so that what it left there does not run into the next
 * test: `am force-stop`, which ends an instrumentation with its app's process, again before every check, as Gradle's
 * single-use daemon may start one while it shuts down. Says in one sentence whether three checks in a row, within
 * `withinMs`, saw no process of theirs. The device itself is left running: it is not this helper's.
 */
export async function stopOnDevice(
  packages: readonly string[],
  { run = runProcess, env = process.env, everyMs = 1000, withinMs = 30_000 }: { run?: Runner; env?: NodeJS.ProcessEnv; everyMs?: number; withinMs?: number } = {},
): Promise<string> {
  const serial = env['ANDROID_SERIAL'];
  const shell = (...args: string[]) =>
    run(adbCommand(env), [...(serial ? ['-s', serial] : []), 'shell', ...args], { cwd: import.meta.dirname, timeoutMs: 10_000, env });
  const where = serial ? `on ${serial}` : 'on the device';
  const names = packages.join(', ');
  const until = Date.now() + withinMs;
  let quiet = 0;
  let left = '';
  do {
    for (const p of packages) await shell('am', 'force-stop', p);
    // `pidof` prints nothing and fails when there is no such process, as adb does without a device: the echo tells them apart
    const seen = await shell(`pidof ${packages.join(' ')}; echo asked`);
    const lines = seen.stdout.split('\n').map((l) => l.trim()).filter((l) => l !== '');
    const answered = lines.at(-1) === 'asked';
    left = seen.cut.includes('stdout') ? "it cannot be told: adb's answer was cut" : !answered ? `adb: ${seen.stderr.trim() || 'no answer'}` : lines.length > 1 ? `process ${lines[0]} is still there` : '';
    quiet = left === '' ? quiet + 1 : 0;
    if (quiet === QUIET_CHECKS) return `${where} no process of ${names} is left`;
    await new Promise<void>((r) => setTimeout(r, everyMs));
  } while (Date.now() < until);
  return `${where} ${names} could NOT be stopped (${left || 'not seen gone for long enough'}): stop it before the device is used again`;
}
