// How izzy-ds starts a project's Gradle build: the one place that names the command, for every stage that runs Gradle.
//
// `--no-daemon`, so that a build ends when izzy-ds ends it: a daemon is a separate process that stays. With the option
// Gradle still forks a single-use build process when the JVM settings ask for one (they usually do), and that process
// leads its own process group, so ending the client's process tree does not reach it; it stops by itself once its client
// is gone. The limit: for up to about 2 s after a deadline or Ctrl-C a Gradle build process started by the check is
// still alive; it holds no izzy-ds result that is read.
//
// Kotlin: the compiler's default execution strategy is `daemon`, a process of its own that Gradle's `--no-daemon`
// does not change (kotlinlang.org, "Compiler execution strategy"). The strategy is left as the project sets it: forcing
// `in-process` would move compilation into the build process's heap, which a project sized for a separate compiler may not
// have. What a check leaves in the compiler daemon (measured with Kotlin 2.4.21 and Gradle 9.7.1, issue #205):
//   - A daemon the build started stops once its clients are gone, after `shutdownDelayMilliseconds` (default 1 s;
//     kotlinlang.org, "Kotlin daemon", Lifetime). The limit: it is still alive up to about 10 s after the build ends,
//     completed or at its deadline (1.3-1.8 s after a completed build, 3.1-3.4 s after a deadline, with the kit's detekt-v1).
//   - A daemon another build started, which the check's build used because it fits, stays: it is that build's. Our compile
//     in it is cancelled, because the Gradle build process exits by itself once its client is gone (0.7-4.2 s after the
//     deadline in 14 runs). The limit: Kotlin does not look for a cancellation while it generates a module's bytecode, so
//     a compile ended there runs on to the end of that step. A forked build process that dies without exiting (a crash,
//     SIGKILL) would leave its compile running to the end; izzy-ds never signals that process.
// test/adapters/android/gradle.slow.test.ts runs these real builds (IZZY_DS_SLOW_TESTS=1) and asserts the limits.
import { constants } from 'node:fs';
import { access, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { withHint } from '../../check/hints.js';

export type GradleLaunch =
  | { ok: true; command: string; args: string[] } // `args` go first: the caller's tasks and properties follow
  | { ok: false; problem: string }; // nothing is to be spawned; `problem` is the text to report

/**
 * The command for the Gradle root `gradleDir` (an absolute path), once its wrapper is proven: `gradlew` directly in that
 * folder, a regular file (not a link, which could lead anywhere), executable, and, when `root` is given, the folder
 * inside that repository. Called before anything else is started or made (the run folder, adb), so a bad wrapper costs
 * nothing.
 */
export async function gradleLaunch(gradleDir: string, platform: NodeJS.Platform = process.platform, root?: string): Promise<GradleLaunch> {
  // `gradlew.bat` is a batch file, which Node starts only through a shell (docs: child_process, "Spawning .bat and .cmd
  // files on Windows"), and izzy-ds starts nothing through one.
  if (platform === 'win32') {
    return { ok: false, problem: withHint('the Android checks that run Gradle do not run on Windows in this version', 'run the check on macOS or Linux') };
  }
  const wrapper = path.join(gradleDir, 'gradlew');
  const fail = (problem: string, hint: string): GradleLaunch => ({ ok: false, problem: withHint(problem, hint) });
  const where = 'platforms.android.options.gradleRoot';
  if (root !== undefined) {
    const [top, dir] = await Promise.all([realpath(root), realpath(gradleDir).catch(() => null)]);
    if (dir === null) return fail(`the Gradle root ${gradleDir} does not exist`, `set ${where} to the folder that holds gradlew`);
    const rel = path.relative(top, dir);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      return fail(`the Gradle root ${gradleDir} resolves to ${dir}, outside the repository`, `set ${where} to a folder of this repository that holds gradlew`);
    }
  }
  let st;
  try {
    st = await lstat(wrapper);
  } catch {
    return fail(`no Gradle wrapper at ${wrapper}`, `set ${where} to the folder that holds gradlew, or add the wrapper there (gradle wrapper)`);
  }
  if (st.isSymbolicLink()) return fail(`${wrapper} is a link; izzy-ds runs only a wrapper that is a regular file`, 'replace the link with the wrapper script itself (gradle wrapper)');
  if (!st.isFile()) return fail(`${wrapper} is not a regular file`, 'replace it with the Gradle wrapper script (gradle wrapper)');
  try {
    await access(wrapper, constants.X_OK);
  } catch {
    return fail(`${wrapper} is not executable`, `make it executable (chmod +x ${wrapper}, and git update-index --chmod=+x on the file to keep it so)`);
  }
  return { ok: true, command: wrapper, args: ['--no-daemon', '--console=plain'] };
}
