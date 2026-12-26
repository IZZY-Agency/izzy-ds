// Finding the JDK is two steps that never merge (review codex-1 A02):
// - locateJava picks the candidate launcher and checks it is a usable file; it runs nothing;
// - probeJava runs `<bin> -version` and reads the banner.
// The caller puts the kit's trust check (trustExecutables, Task 8) between them for a launcher the repository's config
// named: nothing here runs a binary `platforms.android.options.javaHome` points at before the caller says so.
import { accessSync, constants, lstatSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { loadCompat } from '../../core/compat.js';
import { ANDROID_EXTERNAL_TOOLS } from './tools.js';
import { KEPT, type Runner } from './exec.js';
import type { AndroidOptions } from './options.js';

export interface JavaInfo {
  bin: string; // absolute real path (a PATH hit is resolved), so the trust store can digest it
  major: number;
}

/** Where the candidate came from: `config` is the repository's own setting, the rest are the user's environment. */
export type JavaSource = 'config' | 'IZZY_DS_JAVA_HOME' | 'JAVA_HOME' | 'PATH';
export interface JavaCandidate {
  bin: string; // absolute real path
  source: JavaSource;
}

/** The launcher's file name on a platform: `java.exe` on Windows, else `java`. */
export const javaLauncherName = (platform: NodeJS.Platform = process.platform): string => (platform === 'win32' ? 'java.exe' : 'java');

/**
 * The major version from the first line of the `-version` banner (stderr), `openjdk version "21.0.5" …` or
 * `java version "1.8.0_392" …` ('1.8.0_392' -> 8, '21.0.5' -> 21, '25' -> 25). The JVM's own `Picked up …` notices
 * (JAVA_TOOL_OPTIONS and the like) come before the banner and are skipped; any other first line is no banner, and a
 * version-like text further down never counts.
 */
export function javaMajorFromBanner(stderr: string): number | null {
  const lines = stderr.split(/\r?\n/).filter((l) => l.trim() !== '' && !l.startsWith('Picked up '));
  const m = /^(?:openjdk|java) version "(\d+)(?:\.(\d+))?[^"]*"/.exec(lines[0] ?? '');
  if (!m) return null;
  const first = Number(m[1]);
  return first === 1 && m[2] !== undefined ? Number(m[2]) : first;
}

// A usable launcher: a regular file (through links, which are resolved), executable on POSIX.
function unusable(bin: string, platform: NodeJS.Platform): string | null {
  try {
    lstatSync(bin);
  } catch {
    return `${bin} does not exist`;
  }
  let st;
  try {
    st = statSync(bin);
  } catch {
    return `${bin} is a link that leads nowhere`;
  }
  if (!st.isFile()) return `${bin} is not a file`;
  if (platform !== 'win32') {
    try {
      accessSync(bin, constants.X_OK);
    } catch {
      return `${bin} is not executable`;
    }
  }
  return null;
}

/**
 * options.javaHome, IZZY_DS_JAVA_HOME, JAVA_HOME, then PATH. The first home that is set decides: a home that is relative,
 * or whose bin/java is missing or not a usable launcher, is a problem naming it, never a silent fall-through to another
 * JDK. A relative javaHome is refused: Plan 6 Task 7 gives it no base, and the folder izzy-ds runs from must not choose
 * which binary runs. Runs nothing.
 */
export function locateJava(options: AndroidOptions, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): JavaCandidate | { problem: string } {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const name = javaLauncherName(platform);
  const homes: [JavaSource, string, string | undefined][] = [
    ['config', 'platforms.android.options.javaHome', options.javaHome],
    ['IZZY_DS_JAVA_HOME', 'IZZY_DS_JAVA_HOME', env['IZZY_DS_JAVA_HOME']],
    ['JAVA_HOME', 'JAVA_HOME', env['JAVA_HOME']],
  ];
  for (const [source, label, home] of homes) {
    if (!home) continue;
    if (!p.isAbsolute(home)) {
      return { problem: `${label} is ${JSON.stringify(home)}, a relative path; give the JDK's absolute path (a relative one would depend on the folder izzy-ds runs from)` };
    }
    const bin = p.join(home, 'bin', name);
    const why = unusable(bin, platform);
    if (why !== null) return { problem: `${label} is ${JSON.stringify(home)} but ${why}` };
    return { bin: realpathSync.native(bin), source };
  }
  for (const dir of (env['PATH'] ?? '').split(platform === 'win32' ? ';' : ':')) {
    if (dir === '' || !p.isAbsolute(dir)) continue; // a relative PATH entry would make the current folder choose
    const bin = p.join(dir, name);
    if (unusable(bin, platform) === null) return { bin: realpathSync.native(bin), source: 'PATH' };
  }
  return { problem: 'no java found (set platforms.android.options.javaHome, IZZY_DS_JAVA_HOME or JAVA_HOME, or put a JDK 21 on PATH)' };
}

/** Runs `<bin> -version` for the candidate the caller has cleared, and checks the major against compat's pin. */
export async function probeJava(candidate: JavaCandidate, env: NodeJS.ProcessEnv, run: Runner): Promise<JavaInfo | { problem: string }> {
  const pinned = (await loadCompat()).tools['java'];
  const { bin } = candidate;
  let result;
  try {
    result = await run(bin, ['-version'], { cwd: path.dirname(bin), timeoutMs: 30_000, env });
  } catch (err) {
    return { problem: `cannot run ${bin}: ${(err as Error).message}` };
  }
  if (result.timedOut) return { problem: `${bin} -version timed out` };
  if (result.code !== 0) return { problem: `${bin} -version failed: ${result.stderr.trim().slice(0, 200)}` };
  if (result.cut.includes('stderr')) return { problem: `${bin} -version printed more than ${KEPT}, so its banner is not read; run it by hand to see what it prints` };
  const major = javaMajorFromBanner(result.stderr);
  if (major === null) return { problem: `cannot read a Java version from the banner of ${bin} -version` };
  if (String(major) !== pinned) {
    const detektV1 = ANDROID_EXTERNAL_TOOLS.find((t) => t.id === 'detekt-cli' && t.engine === 'v1')?.version ?? 'v1';
    return {
      problem:
        `${bin} is Java ${major}; izzy-ds pins JDK ${pinned} (detekt ${detektV1} crashes on newer JDKs, detekt#9772). ` +
        `Install JDK ${pinned} and point JAVA_HOME or platforms.android.options.javaHome at it.`,
    };
  }
  return { bin, major };
}
