import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runProcess } from '../../../src/adapters/android/exec.js';
import { gradleLaunch } from '../../../src/adapters/android/gradle.js';
import { locateJava, probeJava } from '../../../src/adapters/android/java.js';
import { androidOptionsSchema } from '../../../src/adapters/android/options.js';
import { isCI } from '../../../src/core/env.js';
import { tempDir } from '../../helpers/temp.js';

const root = path.resolve('native/android');

describe('gradleLaunch', () => {
  // test input: a Gradle root holding a wrapper script, inside a repository
  function repo(): { root: string; dir: string } {
    const root = realpathSync(tempDir('izzy-gradle-launch-'));
    const dir = path.join(root, 'mobile');
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'gradlew'), '#!/bin/sh\n', { mode: 0o755 });
    return { root, dir };
  }

  it.each(['darwin', 'linux'] as const)("on %s gives the root's wrapper, without a daemon and with plain output", async (platform) => {
    const { root: r, dir } = repo();
    expect(await gradleLaunch(dir, platform, r)).toEqual({ ok: true, command: path.join(dir, 'gradlew'), args: ['--no-daemon', '--console=plain'] });
  });

  it('on win32 gives the problem to report, and no command to spawn, before looking at the wrapper', async () => {
    expect(await gradleLaunch(path.join(root, 'no-such-folder'), 'win32')).toEqual({
      ok: false,
      problem: expect.stringContaining('the Android checks that run Gradle do not run on Windows in this version'),
    });
  });

  it('refuses a missing wrapper, a link, a folder, a file that is not executable and a Gradle root outside the repository (R19)', async () => {
    const missing = repo();
    unlinkSync(path.join(missing.dir, 'gradlew'));
    expect(await gradleLaunch(missing.dir, 'linux', missing.root)).toMatchObject({ ok: false, problem: expect.stringMatching(/no Gradle wrapper at .*gradlew.*gradleRoot/s) });

    const linked = repo();
    writeFileSync(path.join(linked.root, 'real-gradlew'), '#!/bin/sh\n', { mode: 0o755 });
    unlinkSync(path.join(linked.dir, 'gradlew'));
    symlinkSync(path.join(linked.root, 'real-gradlew'), path.join(linked.dir, 'gradlew'));
    expect(await gradleLaunch(linked.dir, 'linux', linked.root)).toMatchObject({ ok: false, problem: expect.stringMatching(/gradlew is a link.*regular file/s) });

    const folder = repo();
    unlinkSync(path.join(folder.dir, 'gradlew'));
    mkdirSync(path.join(folder.dir, 'gradlew'));
    expect(await gradleLaunch(folder.dir, 'linux', folder.root)).toMatchObject({ ok: false, problem: expect.stringMatching(/gradlew is not a regular file/) });

    const plain = repo();
    chmodSync(path.join(plain.dir, 'gradlew'), 0o644);
    expect(await gradleLaunch(plain.dir, 'linux', plain.root)).toMatchObject({ ok: false, problem: expect.stringMatching(/gradlew is not executable.*chmod \+x/s) });

    const outside = repo();
    const elsewhere = realpathSync(tempDir('izzy-gradle-elsewhere-'));
    writeFileSync(path.join(elsewhere, 'gradlew'), '#!/bin/sh\n', { mode: 0o755 });
    symlinkSync(elsewhere, path.join(outside.root, 'linked-root'));
    expect(await gradleLaunch(path.join(outside.root, 'linked-root'), 'linux', outside.root)).toMatchObject({ ok: false, problem: expect.stringMatching(/outside the repository/) });
  });
});

// ---- a real build ----
//
// Needs JDK 21 (JAVA_HOME, IZZY_DS_JAVA_HOME or PATH). With `--no-daemon` Gradle still runs the build in a single-use
// process that leads its own process group, so runProcess's tree kill ends only the client. The build process then stops
// by itself: measured about 1 s after the deadline, in each case below. The 10 s window is the margin.

const DEADLINE_MS = 30_000; // the build reaches its task after a few seconds; the rest is margin for a loaded machine
const GONE_WITHIN_MS = 10_000;

/** The JDK 21 to run a real build with, or why there is none to. */
async function jdk21(): Promise<{ home: string } | { skip: string }> {
  if (process.platform === 'win32') return { skip: 'izzy-ds does not run Gradle on Windows' };
  if (isCI(process.env)) return { skip: 'CI has no Android job' };
  const found = locateJava(androidOptionsSchema.parse({}), process.env);
  if ('problem' in found) return { skip: found.problem };
  const probed = await probeJava(found, process.env, runProcess);
  return 'problem' in probed ? { skip: probed.problem } : { home: path.dirname(path.dirname(probed.bin)) };
}
const jdk = await jdk21();

// test inputs: tasks that never end by themselves; each writes the id of the process that runs the build
const task = (body: string) => `tasks.register("hang") {
    val pid = layout.projectDirectory.file("task.pid").asFile
    doLast {
        pid.writeText(ProcessHandle.current().pid().toString())
        ${body}
    }
}
`;
const SLEEPS = task('Thread.sleep(600_000)');
const CASES = [
  { name: 'a sleeping task', build: SLEEPS, jvmargs: false },
  { name: 'forced by org.gradle.jvmargs', build: SLEEPS, jvmargs: true },
  { name: 'a task that ignores interrupts', build: task('repeat(6000) { try { Thread.sleep(100) } catch (e: InterruptedException) {} }'), jvmargs: false },
  {
    // as a test task has its worker JVM
    name: 'a task with a child JVM',
    build: `tasks.register<Exec>("hang") {
    commandLine(System.getProperty("java.home") + "/bin/java", file("Hang.java").absolutePath)
}
`,
    jvmargs: false,
  },
];
const CHILD = `import java.nio.file.*;
class Hang {
  public static void main(String[] args) throws Exception {
    Files.writeString(Path.of("task.pid"), String.valueOf(ProcessHandle.current().parent().get().pid()));
    Files.writeString(Path.of("child.started"), "");
    Thread.sleep(600_000);
  }
}
`;

/** A scratch Gradle project with the repository's wrapper. Its folder's name marks the processes of this build. */
function scratchBuild(build: string, jvmargs: boolean): string {
  const dir = realpathSync(tempDir('izzy-gradle-deadline-'));
  mkdirSync(path.join(dir, 'gradle/wrapper'), { recursive: true });
  for (const f of ['gradlew', 'gradle/wrapper/gradle-wrapper.jar', 'gradle/wrapper/gradle-wrapper.properties']) {
    copyFileSync(path.join(root, f), path.join(dir, f));
  }
  chmodSync(path.join(dir, 'gradlew'), 0o755);
  writeFileSync(path.join(dir, 'settings.gradle.kts'), 'rootProject.name = "izzy-ds-scratch"\n');
  writeFileSync(path.join(dir, 'build.gradle.kts'), build);
  writeFileSync(path.join(dir, 'Hang.java'), CHILD);
  if (jvmargs) writeFileSync(path.join(dir, 'gradle.properties'), `org.gradle.jvmargs=-Xmx384m -XX:HeapDumpPath=${dir}/heap\n`);
  return dir;
}

/**
 * The live Java processes of the build in `dir`: those whose command line names the folder (the client, a child JVM, a
 * build process given org.gradle.jvmargs), and the one that ran the task (its command line does not name the folder).
 */
function javaProcesses(dir: string): number[] {
  const file = path.join(dir, 'task.pid');
  const taskPid = existsSync(file) ? Number(readFileSync(file, 'utf8')) : null;
  return execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' })
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter((m) => m !== null && m[2]!.includes('java') && (m[2]!.includes(dir) || Number(m[1]) === taskPid))
    .map((m) => Number(m![1]));
}

describe('a real Gradle build ended at its deadline', () => {
  it.for(CASES)('leaves no Java process alive: $name', { timeout: DEADLINE_MS + 60_000 }, async ({ build, jvmargs }, t) => {
    if ('skip' in jdk) t.skip(`needs JDK 21: ${jdk.skip}`);
    const dir = scratchBuild(build, jvmargs);
    const gradle = await gradleLaunch(dir);
    if (!gradle.ok) throw new Error(gradle.problem);
    const env = { ...process.env, JAVA_HOME: (jdk as { home: string }).home };
    try {
      const result = await runProcess(gradle.command, [...gradle.args, 'hang'], { cwd: dir, timeoutMs: DEADLINE_MS, env });
      expect(result.timedOut, result.stdout + result.stderr).toBe(true);
      expect(existsSync(path.join(dir, 'task.pid')), `the build had not reached its task: ${result.stdout}`).toBe(true);
      if (build.includes('Hang.java')) expect(existsSync(path.join(dir, 'child.started'))).toBe(true);
      const ended = Date.now();
      while (javaProcesses(dir).length > 0 && Date.now() < ended + GONE_WITHIN_MS) await new Promise((r) => setTimeout(r, 100));
      expect(javaProcesses(dir)).toEqual([]);
      if (jvmargs) expect(result.stdout).toContain('single-use Daemon process will be forked');
      process.stdout.write(`no Java process of the build left ${Date.now() - ended} ms after the deadline\n`);
    } finally {
      for (const pid of javaProcesses(dir)) process.kill(pid, 'SIGKILL'); // a failed run leaves nothing behind
    }
  });
});
