// Real Gradle builds through gradleLaunch and runProcess (run with IZZY_DS_SLOW_TESTS=1; needs JDK 21 through JAVA_HOME,
// IZZY_DS_JAVA_HOME or PATH, and, for the Kotlin compile, the kit's Gradle dependencies in reach).
//
// Every process a build starts carries the environment variable IZZY_DS_BUILD_MARK=<a fresh id> from its start (the
// client gets it from runProcess's env, and each JVM it forks inherits it), so the clean-up finds them all by it, even
// before a task has run. The clean-up runs in afterEach, which vitest runs when a test times out too.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runProcess } from '../../../src/adapters/android/exec.js';
import { gradleLaunch } from '../../../src/adapters/android/gradle.js';
import { locateJava, probeJava } from '../../../src/adapters/android/java.js';
import { androidOptionsSchema } from '../../../src/adapters/android/options.js';
import { tempDir } from '../../helpers/temp.js';

const KIT = path.resolve('native/android');
const MARK = 'IZZY_DS_BUILD_MARK';
// The contract in src/adapters/android/gradle.ts: every process of the build is gone within this after its end.
const GONE_WITHIN_MS = 2_000;
const POLL_MS = 50;

/** The JDK 21 to run a real build with, or why there is none to. */
async function jdk21(): Promise<{ home: string } | { skip: string }> {
  if (process.platform === 'win32') return { skip: 'izzy-ds does not run Gradle on Windows' };
  const found = locateJava(androidOptionsSchema.parse({}), process.env);
  if ('problem' in found) return { skip: found.problem };
  const probed = await probeJava(found, process.env, runProcess);
  return 'problem' in probed ? { skip: probed.problem } : { home: path.dirname(path.dirname(probed.bin)) };
}
const jdk = await jdk21();

interface Proc {
  pid: number;
  kind: string;
}
const kindOf = (command: string): string =>
  /KotlinCompileDaemon/.test(command) ? 'Kotlin compiler daemon'
    : /GradleWrapperMain|gradle-wrapper\.jar/.test(command) ? 'Gradle client'
      : /GradleDaemon|GradleWorkerMain|gradle-daemon-main/.test(command) ? 'Gradle build process'
        : /^\S*java\b/.test(command) ? 'other JVM' : 'other';

/** The live processes that carry the mark `mark` in their environment (ps shows the environment of one's own processes). */
function marked(mark: string): Proc[] {
  // Linux's ps shows an environment only by its BSD options, which stand without a dash and apart from the others
  const envFlag = process.platform === 'darwin' ? ['-axE', '-ww'] : ['axeww'];
  return execFileSync('ps', [...envFlag, '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null && m[2]!.includes(`${MARK}=${mark}`) && !m[2]!.startsWith('ps '))
    .map((m) => ({ pid: Number(m[1]), kind: kindOf(m[2]!) }));
}

const marks: string[] = [];
afterEach(() => {
  // a failed or timed-out test leaves nothing behind
  for (const mark of marks.splice(0)) for (const p of marked(mark)) {
    try {
      process.kill(p.pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
});

interface Lifetime {
  kind: string;
  firstMs: number; // since the build started
  lastMs: number; // last seen alive
}

/**
 * Runs `tasks` in `dir` through gradleLaunch with a fresh mark, watching every marked process, until the run ends and
 * every marked process is gone (or `waitMs` after the end). Returns the lifetimes and how long after the end the last
 * one was seen.
 */
async function watchBuild(dir: string, tasks: string[], timeoutMs: number, waitMs: number) {
  const mark = randomUUID();
  marks.push(mark);
  const gradle = await gradleLaunch(dir);
  if (!gradle.ok) throw new Error(gradle.problem);
  const env = { ...process.env, JAVA_HOME: (jdk as { home: string }).home, [MARK]: mark };
  const seen = new Map<number, Lifetime>();
  const start = Date.now();
  const look = () => {
    const now = Date.now() - start;
    for (const p of marked(mark)) {
      const l = seen.get(p.pid);
      if (l === undefined) seen.set(p.pid, { kind: p.kind, firstMs: now, lastMs: now });
      else l.lastMs = now;
    }
  };
  const watcher = setInterval(look, POLL_MS);
  const result = await runProcess(gradle.command, [...gradle.args, ...tasks], { cwd: dir, timeoutMs, env });
  const endMs = Date.now() - start;
  while (marked(mark).length > 0 && Date.now() - start < endMs + waitMs) {
    look();
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  clearInterval(watcher);
  look();
  const left = marked(mark);
  const lastMs = Math.max(endMs, ...[...seen.values()].map((l) => l.lastMs));
  return { result, endMs, goneAfterMs: lastMs - endMs, left, lifetimes: [...seen.entries()].map(([pid, l]) => ({ pid, ...l })) };
}

const report = (what: string, w: Awaited<ReturnType<typeof watchBuild>>) => {
  process.stdout.write(`${what}: the build ended at ${w.endMs} ms; the last process was seen ${w.goneAfterMs} ms after\n`);
  for (const l of w.lifetimes) process.stdout.write(`  ${l.pid} ${l.kind}: ${l.firstMs}-${l.lastMs} ms (${l.lastMs - w.endMs} ms after the end)\n`);
};

// test inputs: tasks that never end by themselves
const task = (body: string) => `tasks.register("hang") {
    val started = layout.projectDirectory.file("task.started").asFile
    doLast {
        started.writeText("")
        ${body}
    }
}
`;
const SLEEPS = task('Thread.sleep(600_000)');
const CHILD = `import java.nio.file.*;
class Hang {
  public static void main(String[] args) throws Exception {
    Files.writeString(Path.of("task.started"), "");
    Thread.sleep(600_000);
  }
}
`;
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
const DEADLINE_MS = 30_000; // the build reaches its task after a few seconds; the rest is margin for a loaded machine

/** A scratch Gradle project with the kit's wrapper. */
function scratchBuild(build: string, jvmargs: boolean): string {
  const dir = realpathSync(tempDir('izzy-gradle-deadline-'));
  mkdirSync(path.join(dir, 'gradle/wrapper'), { recursive: true });
  for (const f of ['gradlew', 'gradle/wrapper/gradle-wrapper.jar', 'gradle/wrapper/gradle-wrapper.properties']) copyFileSync(path.join(KIT, f), path.join(dir, f));
  chmodSync(path.join(dir, 'gradlew'), 0o755);
  writeFileSync(path.join(dir, 'settings.gradle.kts'), 'rootProject.name = "izzy-ds-scratch"\n');
  writeFileSync(path.join(dir, 'build.gradle.kts'), build);
  writeFileSync(path.join(dir, 'Hang.java'), CHILD);
  if (jvmargs) writeFileSync(path.join(dir, 'gradle.properties'), 'org.gradle.jvmargs=-Xmx384m\n');
  return dir;
}

describe('a real Gradle build ended at its deadline', () => {
  it.for(CASES)(`leaves no process of the build alive ${GONE_WITHIN_MS} ms after the deadline: $name`, { timeout: DEADLINE_MS + 60_000 }, async ({ build, jvmargs }, t) => {
    if ('skip' in jdk) t.skip(`needs JDK 21: ${jdk.skip}`);
    const dir = scratchBuild(build, jvmargs);
    const w = await watchBuild(dir, ['hang'], DEADLINE_MS, 15_000);
    report(t.task.name, w);
    expect(w.result.timedOut, w.result.stdout + w.result.stderr).toBe(true);
    expect(existsSync(path.join(dir, 'task.started')), `the build had not reached its task: ${w.result.stdout}`).toBe(true);
    if (jvmargs) expect(w.result.stdout).toContain('single-use Daemon process will be forked');
    expect(w.left).toEqual([]);
    expect(w.goneAfterMs).toBeLessThanOrEqual(GONE_WITHIN_MS);
  });
});

// The Kotlin compiler (Kotlin 2.4.21's default strategy is a compiler daemon, a process of its own: kotlinlang.org,
// "Compiler execution strategy"). The kit's own detekt-v1 module (it compiles rules-core) is compiled from scratch in a
// copy of native/android, once to the end and once ended by the deadline while it compiles.
const KOTLIN_TASKS = [':detekt-v1:compileKotlin', '--rerun-tasks', '--no-build-cache'];
const KOTLIN_GONE_WITHIN_MS = 10_000;
const KOTLIN_DAEMON = 'Kotlin compiler daemon';

/**
 * What a watched Kotlin build must show: the compiler daemon was observed (else the run says nothing about it), it was
 * gone within its bound after the end, and every other process within the Gradle bound.
 */
function expectKotlinBuildGone(what: string, w: Awaited<ReturnType<typeof watchBuild>>) {
  const after = (kotlin: boolean) => w.lifetimes.filter((l) => (l.kind === KOTLIN_DAEMON) === kotlin).map((l) => l.lastMs - w.endMs);
  expect(after(true).length, `${what}: no Kotlin compiler daemon was observed`).toBeGreaterThan(0);
  expect(w.left, what).toEqual([]);
  expect(Math.max(0, ...after(true)), `${what}: the Kotlin compiler daemon`).toBeLessThanOrEqual(KOTLIN_GONE_WITHIN_MS);
  expect(Math.max(0, ...after(false)), `${what}: the Gradle processes`).toBeLessThanOrEqual(GONE_WITHIN_MS);
}

describe('a real Kotlin compile', () => {
  it('leaves no process of the build alive after it ends, completed or at its deadline', { timeout: 900_000 }, async (t) => {
    if ('skip' in jdk) t.skip(`needs JDK 21: ${jdk.skip}`);
    const dir = realpathSync(tempDir('izzy-gradle-kotlin-'));
    cpSync(KIT, dir, { recursive: true, filter: (src) => !/[/\\](build|\.gradle)$/.test(src) });

    const done = await watchBuild(dir, KOTLIN_TASKS, 600_000, 30_000);
    report('completed', done);
    expect(done.result.code, done.result.stdout + done.result.stderr).toBe(0);
    expectKotlinBuildGone('completed', done);

    // The deadline falls while the compiler works: halfway between the completed run's first sight of the daemon and its
    // end. The two builds don't keep the same time: in 18 CI runs (2026-12-23 and 24) this one's daemon came between 3.3 s
    // before and 1.0 s after the other's, and in run 51513153413 it hadn't come 1 s after, where the deadline then was.
    // Halfway leaves at least 6.7 s on either side in all of them.
    const deadline = Math.round((done.lifetimes.find((l) => l.kind === KOTLIN_DAEMON)!.firstMs + done.endMs) / 2);
    const ended = await watchBuild(dir, KOTLIN_TASKS, deadline, 30_000);
    report(`ended at ${deadline} ms`, ended);
    expect(ended.result.timedOut).toBe(true);
    expectKotlinBuildGone(`ended at ${deadline} ms`, ended);
  });
});
