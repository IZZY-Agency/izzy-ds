import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { loadCompat } from '../../core/compat.js';
import { ANDROID_EXTERNAL_TOOLS } from './tools.js';
import type { Runner } from './exec.js';
import type { AndroidOptions } from './options.js';

export interface JavaInfo {
  bin: string; // absolute real path (a PATH hit is resolved), so the trust store can digest it
  major: number;
}

const BIN = process.platform === 'win32' ? 'java.exe' : 'java';

// '1.8.0_392' -> 8, '21.0.5' -> 21, '25' -> 25.
function majorOf(text: string): number | null {
  const m = /version "(\d+)(?:\.(\d+))?/.exec(text);
  if (!m) return null;
  const first = Number(m[1]);
  return first === 1 && m[2] !== undefined ? Number(m[2]) : first;
}

function isExecutable(p: string): boolean {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isFile(p: string): boolean {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
}

// options.javaHome, IZZY_DS_JAVA_HOME, JAVA_HOME, then PATH. The first home that is set decides: a home without
// bin/java is a problem, never a silent fall-through to another JDK.
function locate(options: AndroidOptions, env: NodeJS.ProcessEnv): { bin: string } | { problem: string } {
  const homes: [string, string | undefined][] = [
    ['platforms.android.options.javaHome', options.javaHome],
    ['IZZY_DS_JAVA_HOME', env['IZZY_DS_JAVA_HOME']],
    ['JAVA_HOME', env['JAVA_HOME']],
  ];
  for (const [label, home] of homes) {
    if (!home) continue;
    const bin = join(home, 'bin', BIN);
    if (!isFile(bin)) return { problem: `${label} is ${JSON.stringify(home)} but ${bin} does not exist` };
    return { bin: realpathSync.native(bin) };
  }
  for (const dir of (env['PATH'] ?? '').split(delimiter)) {
    if (dir === '') continue;
    const bin = join(dir, BIN);
    if (isFile(bin) && isExecutable(bin)) return { bin: realpathSync.native(bin) };
  }
  return { problem: 'no java found (set platforms.android.options.javaHome, IZZY_DS_JAVA_HOME or JAVA_HOME, or put a JDK 21 on PATH)' };
}

export async function resolveJava(options: AndroidOptions, env: NodeJS.ProcessEnv, run: Runner): Promise<JavaInfo | { problem: string }> {
  const pinned = (await loadCompat()).tools['java'];
  const found = locate(options, env);
  if ('problem' in found) return { problem: `${found.problem}; izzy-ds needs JDK ${pinned}` };
  let result;
  try {
    result = await run(found.bin, ['-version'], { cwd: dirname(found.bin), timeoutMs: 30_000, env });
  } catch (err) {
    return { problem: `cannot run ${found.bin}: ${(err as Error).message}` };
  }
  if (result.code !== 0) return { problem: `${found.bin} -version failed${result.timedOut ? ' (timed out)' : ''}: ${result.stderr.trim().slice(0, 200)}` };
  const major = majorOf(result.stderr) ?? majorOf(result.stdout);
  if (major === null) return { problem: `cannot read a Java version from ${found.bin} -version` };
  if (String(major) !== pinned) {
    const detektV1 = ANDROID_EXTERNAL_TOOLS.find((t) => t.id === 'detekt-cli' && t.engine === 'v1')?.version ?? 'v1';
    return {
      problem:
        `${found.bin} is Java ${major}; izzy-ds pins JDK ${pinned} (detekt ${detektV1} crashes on newer JDKs, detekt#9772). ` +
        `Install JDK ${pinned} and point JAVA_HOME or platforms.android.options.javaHome at it.`,
    };
  }
  return { bin: found.bin, major };
}
