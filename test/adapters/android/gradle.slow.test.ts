// Real Gradle builds through gradleLaunch and runProcess (run with IZZY_DS_SLOW_TESTS=1; needs JDK 21 through JAVA_HOME,
// IZZY_DS_JAVA_HOME or PATH, and, for the Kotlin compile, the kit's Gradle dependencies in reach).
//
// Every process a build starts carries the environment variable IZZY_DS_BUILD_MARK=<a fresh id> from its start (the
// client gets it from runProcess's env, and each JVM it forks inherits it), so the clean-up finds them all by it, even
// before a task has run. The clean-up runs in afterEach, which vitest runs when a test times out too.
//
// No time in this file stands for how long Gradle takes to get somewhere (issue #205). A deadline falls when the build
// has reached what the test is about. HANG_MS only ends a build that never gets there; the *_GONE_WITHIN_MS bounds are
// what gradle.ts promises.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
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
// A guard against a hang, not a measure of speed: no build here is meant to take this long on any machine.
const HANG_MS = 300_000;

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

/** Waits for `what`, up to `limitMs`; whether it came true. */
async function until(what: () => boolean, limitMs: number): Promise<boolean> {
  for (const end = Date.now() + limitMs; !what(); ) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  return true;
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
 * runProcess with its deadline in the caller's hand. `deadline()` runs, at once, what runProcess's own timer would run
 * at `timeoutMs`: the timer is found by that delay among those runProcess sets as it starts (it does so before it
 * returns). Nobody calling it, the deadline falls at `timeoutMs` as ever.
 */
function startProcess(command: string, args: string[], opts: { cwd: string; timeoutMs: number; env: NodeJS.ProcessEnv }) {
  const timers = vi.spyOn(globalThis, 'setTimeout');
  try {
    const run = runProcess(command, args, opts);
    const own = timers.mock.calls.filter(([, ms]) => ms === opts.timeoutMs);
    if (own.length !== 1) throw new Error(`runProcess set ${own.length} timers of ${opts.timeoutMs} ms, not its one deadline`);
    return { run, deadline: own[0]![0] as () => void };
  } finally {
    timers.mockRestore();
  }
}

interface Watch {
  /** The deadline falls as soon as this is true; without it the build runs to its end. */
  deadlineWhen?: () => boolean;
  /** How long after the build's end its processes are watched. */
  waitMs: number;
  env?: NodeJS.ProcessEnv;
}

/**
 * Runs `tasks` in `dir` through gradleLaunch with a fresh mark, watching every marked process, until the run ends and
 * every marked process is gone (or `waitMs` after the end). Returns whether the deadline was the one asked for, the
 * lifetimes and how long after the end the last process was seen.
 */
async function watchBuild(dir: string, tasks: string[], { deadlineWhen, waitMs, env: extra }: Watch) {
  const mark = randomUUID();
  marks.push(mark);
  const gradle = await gradleLaunch(dir);
  if (!gradle.ok) throw new Error(gradle.problem);
  const env = { ...process.env, ...extra, JAVA_HOME: (jdk as { home: string }).home, [MARK]: mark };
  const seen = new Map<number, Lifetime>();
  const start = Date.now();
  let ended = false;
  let reached = false;
  const { run, deadline } = startProcess(gradle.command, [...gradle.args, ...tasks], { cwd: dir, timeoutMs: HANG_MS, env });
  const look = () => {
    const now = Date.now() - start;
    for (const p of marked(mark)) {
      const l = seen.get(p.pid);
      if (l === undefined) seen.set(p.pid, { kind: p.kind, firstMs: now, lastMs: now });
      else l.lastMs = now;
    }
    if (!ended && !reached && deadlineWhen?.()) {
      reached = true;
      deadline();
    }
  };
  const watcher = setInterval(look, POLL_MS);
  const result = await run;
  ended = true;
  const endedAt = Date.now();
  const endMs = endedAt - start;
  while (marked(mark).length > 0 && Date.now() - start < endMs + waitMs) {
    look();
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  clearInterval(watcher);
  look();
  const left = marked(mark);
  const lastMs = Math.max(endMs, ...[...seen.values()].map((l) => l.lastMs));
  return { result, reached, endedAt, endMs, goneAfterMs: lastMs - endMs, left, lifetimes: [...seen.entries()].map(([pid, l]) => ({ pid, ...l })) };
}

/** The build was ended by the deadline the test asked for, not by the guard against a hang and not by itself. */
function expectEndedAtDeadline(w: Awaited<ReturnType<typeof watchBuild>>, what: string) {
  const how = w.result.timedOut ? `was still on its way after ${w.endMs} ms, the guard against a hang` : `ended by itself after ${w.endMs} ms with code ${w.result.code}`;
  expect(w.reached, `the build never reached ${what}: it ${how}\n${w.result.stdout}${w.result.stderr}`).toBe(true);
  expect(w.result.timedOut, w.result.stdout + w.result.stderr).toBe(true);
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
  it.for(CASES)(`leaves no process of the build alive ${GONE_WITHIN_MS} ms after the deadline: $name`, { timeout: HANG_MS + 60_000 }, async ({ build, jvmargs }, t) => {
    if ('skip' in jdk) t.skip(`needs JDK 21: ${jdk.skip}`);
    const dir = scratchBuild(build, jvmargs);
    const w = await watchBuild(dir, ['hang'], { deadlineWhen: () => existsSync(path.join(dir, 'task.started')), waitMs: 15_000 });
    report(t.task.name, w);
    expectEndedAtDeadline(w, 'its task');
    if (jvmargs) expect(w.result.stdout).toContain('single-use Daemon process will be forked');
    expect(w.left).toEqual([]);
    expect(w.goneAfterMs).toBeLessThanOrEqual(GONE_WITHIN_MS);
  });
});

// The Kotlin compiler (Kotlin 2.4.21's default strategy is a compiler daemon, a process of its own: kotlinlang.org,
// "Compiler execution strategy"). The kit's own detekt-v1 module (it compiles rules-core) is compiled from scratch in a
// copy of native/android, once to the end and once ended by the deadline while it compiles.
//
// A build uses any Kotlin daemon that fits and whose run file it finds (walkDaemons in Kotlin's ClientUtils.kt), another
// build's too. So these builds look in a run-files folder of their own, and their daemon is one they started.
const KOTLIN_TASKS = [':detekt-v1:compileKotlin', '--rerun-tasks', '--no-build-cache'];
const KOTLIN_GONE_WITHIN_MS = 10_000;
const KOTLIN_DAEMON = 'Kotlin compiler daemon';
// What a Kotlin 2.4.21 daemon writes in its log (CompileServiceImpl.kt). A compile whose client is gone ends in an error:
// it can't report to anyone.
const STARTS = /Starting compilation with args/g;
const OVER = /Done with result|SEVERE: Exception: /g;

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

/**
 * A Gradle user home of the test's own: no settings, daemons or init scripts of the machine's. The downloads are the
 * machine's (Gradle locks them between processes), so nothing is fetched twice and CI keeps what is fetched.
 */
function ownGradleHome(): string {
  const machine = process.env.GRADLE_USER_HOME ?? path.join(homedir(), '.gradle');
  const home = realpathSync(tempDir('izzy-gradle-home-'));
  mkdirSync(path.join(home, 'caches'));
  for (const downloads of ['wrapper', 'caches/modules-2']) {
    mkdirSync(path.join(machine, downloads), { recursive: true });
    symlinkSync(realpathSync(path.join(machine, downloads)), path.join(home, downloads));
  }
  return home;
}

/** Where one build's Kotlin daemon puts its run file and its log (Properties.kt and DaemonParams.kt of Kotlin 2.4.21). */
function ownKotlinDaemon() {
  const dir = realpathSync(tempDir('izzy-kotlin-daemon-'));
  const log = path.join(dir, 'daemon.log');
  writeFileSync(log, ''); // the daemon takes the path for a file only when there is one
  mkdirSync(path.join(dir, 'run'));
  return {
    args: [`-Dkotlin.daemon.options=runFilesPath=${path.join(dir, 'run')}`, `-Dkotlin.daemon.log.path=${log}`],
    compiles: () => readFileSync(log, 'utf8').includes('Starting compilation with args'),
    compiled: () => readFileSync(log, 'utf8').includes('Done with result'),
    log: () => readFileSync(log, 'utf8'),
  };
}

// How many copies of the kit's own rules the shared case compiles: enough that the compile is far from its end when the
// deadline falls at its start (172,000 lines, 17-21 s on a fast Mac).
const COPIES = 40;

/** A copy of native/android in a new folder, as nobody has built it. */
function kitCopy(): string {
  const dir = realpathSync(tempDir('izzy-gradle-kotlin-'));
  cpSync(KIT, dir, { recursive: true, filter: (src) => !/[/\\](build|\.gradle)$/.test(src) });
  return dir;
}

/** Test input: the kit's rules again and again, each copy in a package of its own. */
function addCopies(dir: string): void {
  const rules = path.join(dir, 'rules-core/src/main/kotlin/agency/izzy/ds/rules');
  const files = [rules, path.join(dir, 'rules-core/psi-embeddable')].flatMap((from) =>
    readdirSync(from, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.kt')).map((f) => path.join(from, f)));
  for (let i = 1; i <= COPIES; i++) {
    const to = path.join(dir, `rules-core/src/main/kotlin/copies/r${i}`);
    mkdirSync(to, { recursive: true });
    for (const f of files) writeFileSync(path.join(to, path.basename(f)), readFileSync(f, 'utf8').replaceAll('agency.izzy.ds.rules', `agency.izzy.ds.rules${i}`));
  }
}

const classFiles = (dir: string): string[] => {
  const build = path.join(dir, 'detekt-v1/build');
  return existsSync(build) ? readdirSync(build, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.class')) : [];
};

describe('a real Kotlin compile', () => {
  // one for both tests: what Gradle prepares in a new home takes longer than some of the builds
  let env: NodeJS.ProcessEnv = {};
  beforeAll(() => {
    if (!('skip' in jdk)) env = { GRADLE_USER_HOME: ownGradleHome() };
  });

  it('leaves no process of the build alive after it ends, completed or at its deadline', { timeout: 2 * HANG_MS + 120_000 }, async (t) => {
    if ('skip' in jdk) t.skip(`needs JDK 21: ${jdk.skip}`);
    const dir = kitCopy();

    const first = ownKotlinDaemon();
    const done = await watchBuild(dir, [...KOTLIN_TASKS, ...first.args], { waitMs: 30_000, env });
    report('completed', done);
    expect(done.result.code, `${done.result.timedOut ? `not done after ${HANG_MS} ms\n` : ''}${done.result.stdout}${done.result.stderr}`).toBe(0);
    expect(first.compiled(), `the daemon's log tells of no compile that ended:\n${first.log()}`).toBe(true);
    expectKotlinBuildGone('completed', done);

    const second = ownKotlinDaemon();
    let compiledAtDeadline = false;
    const deadlineWhen = () => {
      if (!second.compiles()) return false;
      compiledAtDeadline = second.compiled();
      return true;
    };
    const ended = await watchBuild(dir, [...KOTLIN_TASKS, ...second.args], { deadlineWhen, waitMs: 30_000, env });
    report('ended while it compiled', ended);
    expectEndedAtDeadline(ended, 'its Kotlin compile');
    expect(compiledAtDeadline, 'the compile was over before the deadline').toBe(false);
    expectKotlinBuildGone('ended while it compiled', ended);
  });

  // Issue #205. The daemon belongs to the other build and stays, as it should; our compile in it must not. It is
  // cancelled because the Gradle build process exits by itself once its client is gone: its JVM then deletes the file
  // that says the compile session is alive, and the daemon looks for that file every second (CompileServiceImpl.kt).
  // Measured in 14 builds ended at different points: the compile stopped 0.7-4.2 s after. The limit: Kotlin does not look
  // for a cancellation while it generates a module's bytecode, so a compile ended there runs on to the end of that step.
  // This one is ended as it starts, far from there.
  it("is cancelled at its deadline in another build's daemon, which stays", { timeout: 2 * HANG_MS + 120_000 }, async (t) => {
    if ('skip' in jdk) t.skip(`needs JDK 21: ${jdk.skip}`);
    const daemon = ownKotlinDaemon();
    const count = (what: RegExp) => daemon.log().match(what)?.length ?? 0;

    // the other build: it has compiled in the daemon, and keeps it for as long as it runs
    const theirs = kitCopy();
    appendFileSync(path.join(theirs, 'detekt-v1/build.gradle.kts'), `\n${SLEEPS.replace('doLast {', 'dependsOn("compileKotlin")\n    doLast {')}`);
    let release = false;
    const other = watchBuild(theirs, [':detekt-v1:hang', ...daemon.args], { deadlineWhen: () => release, waitMs: 30_000, env });
    const theirMark = marks.at(-1)!;
    try {
      const holds = () => existsSync(path.join(theirs, 'detekt-v1/task.started'));
      const died = await Promise.race([other, until(holds, HANG_MS).then(() => null)]);
      expect(holds(), `the other build never came to hold its Kotlin daemon\n${died?.result.stdout}${died?.result.stderr}`).toBe(true);

      const ours = kitCopy();
      addCopies(ours);
      const compiles = count(STARTS);
      const overBefore = count(OVER);
      const deadlineWhen = () => count(STARTS) > compiles;
      const ended = await watchBuild(ours, [...KOTLIN_TASKS, ...daemon.args], { deadlineWhen, waitMs: 15_000, env });
      report("ended while it compiled in another build's daemon", ended);
      expectEndedAtDeadline(ended, "its Kotlin compile in the other build's daemon");
      expect(ended.lifetimes.filter((l) => l.kind === KOTLIN_DAEMON), 'the build started a daemon of its own').toEqual([]);
      expect(ended.left).toEqual([]);
      expect(ended.goneAfterMs).toBeLessThanOrEqual(GONE_WITHIN_MS);

      const stopped = await until(() => count(OVER) > overBefore, HANG_MS);
      const afterMs = Date.now() - ended.endedAt;
      process.stdout.write(`  the compile was over ${afterMs} ms after the end at the latest\n`);
      expect(stopped, `the daemon still compiles ${HANG_MS} ms after the build's end`).toBe(true);
      // a compile that runs to its end writes its classes, whether or not anyone is there to be told
      expect(classFiles(ours).length, 'the daemon compiled the ended build to its end').toBe(0);
      expect(afterMs).toBeLessThanOrEqual(KOTLIN_GONE_WITHIN_MS);
      expect(marked(theirMark).map((p) => p.kind), "the other build's processes").toContain(KOTLIN_DAEMON);
    } finally {
      release = true;
      report('the other build', await other);
    }
    expect((await other).left).toEqual([]);
  });
});
