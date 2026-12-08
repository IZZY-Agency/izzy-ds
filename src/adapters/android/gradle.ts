// How izzy-ds starts a project's Gradle build: the one place that names the command, for every stage that runs Gradle.
//
// `--no-daemon`, so that a build ends when izzy-ds ends it: a daemon is a separate process that stays. With the option
// Gradle still forks a single-use build process when the JVM settings ask for one (they usually do), and that process
// leads its own process group, so ending the client's process tree does not reach it; it stops by itself once its client
// is gone. The limit: for up to about 2 s after a deadline or Ctrl-C a Gradle build process started by the check is
// still alive; it holds no izzy-ds result that is read (test/adapters/android/gradle.test.ts runs real builds).
import path from 'node:path';
import { withHint } from '../../check/hints.js';

export type GradleLaunch =
  | { ok: true; command: string; args: string[] } // `args` go first: the caller's tasks and properties follow
  | { ok: false; problem: string }; // nothing is to be spawned; `problem` is the text to report

/** The command for the Gradle root `gradleDir` (an absolute path). */
export function gradleLaunch(gradleDir: string, platform: NodeJS.Platform = process.platform): GradleLaunch {
  // `gradlew.bat` is a batch file, which Node starts only through a shell (docs: child_process, "Spawning .bat and .cmd
  // files on Windows"), and izzy-ds starts nothing through one.
  if (platform === 'win32') {
    return { ok: false, problem: withHint('the Android checks that run Gradle do not run on Windows in this version', 'run the check on macOS or Linux') };
  }
  return { ok: true, command: path.join(gradleDir, 'gradlew'), args: ['--no-daemon', '--console=plain'] };
}
