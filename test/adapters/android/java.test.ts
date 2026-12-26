import { chmodSync, mkdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tempDir } from '../../helpers/temp.js';
import { isAbsolute, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { androidOptionsSchema } from '../../../src/adapters/android/options.js';
import type { Runner } from '../../../src/adapters/android/exec.js';
import { ANDROID_EXTERNAL_TOOLS } from '../../../src/adapters/android/tools.js';
import { javaLauncherName, javaMajorFromBanner, locateJava, probeJava } from '../../../src/adapters/android/java.js';

let tmp: string;
beforeEach(() => {
  tmp = realpathSync.native(tempDir('izzy-java-'));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const LAUNCHER = javaLauncherName(); // the name production looks for on this platform (java.exe on Windows)

// Test input: an empty file standing in for bin/java; the stub runner supplies the `-version` text.
function fakeJdk(name: string): string {
  const home = join(tmp, name);
  mkdirSync(join(home, 'bin'), { recursive: true });
  writeFileSync(join(home, 'bin', LAUNCHER), '');
  chmodSync(join(home, 'bin', LAUNCHER), 0o755);
  return home;
}
const stub = (stderr: string, calls: string[] = []): Runner => async (cmd, args) => {
  calls.push(`${cmd} ${args.join(' ')}`);
  return { code: 0, stdout: '', stderr, timedOut: false, cut: [] };
};
const options = (javaHome?: string) => androidOptionsSchema.parse(javaHome ? { javaHome } : {});

// What a caller does (Task 8 puts its trust check between the two steps).
async function resolveJava(o: ReturnType<typeof options>, env: NodeJS.ProcessEnv, run: Runner) {
  const found = locateJava(o, env);
  return 'problem' in found ? found : probeJava(found, env, run);
}

describe('resolveJava', () => {
  it('JDK 21: major 21, absolute bin', async () => {
    const home = fakeJdk('jdk21');
    const r = await resolveJava(options(home), {}, stub('openjdk version "21.0.5" 2024-10-15\nOpenJDK Runtime Environment'));
    expect(r).toEqual({ bin: join(home, 'bin', LAUNCHER), major: 21 });
    expect(isAbsolute((r as { bin: string }).bin)).toBe(true);
  });

  it('JDK 25 is a problem naming the pin and detekt#9772', async () => {
    const home = fakeJdk('jdk25');
    const r = await resolveJava(options(home), {}, stub('openjdk version "25.0.1" 2025-10-21'));
    expect(r).toEqual({ problem: expect.stringMatching(/21.*9772/s) });
  });

  it('parses 21.0.13.0.3 as 21', async () => {
    const home = fakeJdk('jdk21b');
    const r = await resolveJava(options(home), {}, stub('openjdk version "21.0.13.0.3" 2026-07-21'));
    expect(r).toMatchObject({ major: 21 });
  });

  it.skipIf(process.platform === 'win32')('a non-executable java on PATH is not a hit', async () => {
    const dir = join(tmp, 'noexec');
    mkdirSync(dir);
    writeFileSync(join(dir, 'java'), '');
    chmodSync(join(dir, 'java'), 0o644);
    const calls: string[] = [];
    const r = await resolveJava(options(), { PATH: dir }, stub('openjdk version "21.0.1"', calls));
    expect(r).toEqual({ problem: expect.stringMatching(/no java found/) });
    expect(calls).toEqual([]);
  });

  it('names the pinned detekt v1 version from the tool list', async () => {
    const home = fakeJdk('jdk25b');
    const v1 = ANDROID_EXTERNAL_TOOLS.find((t) => t.id === 'detekt-cli' && t.engine === 'v1')!;
    const r = await resolveJava(options(home), {}, stub('openjdk version "25.0.1"'));
    expect(r).toEqual({ problem: expect.stringContaining(`detekt ${v1.version} crashes`) });
  });

  it('parses 1.8.0_392 as 8', async () => {
    const home = fakeJdk('jdk8');
    const r = await resolveJava(options(home), {}, stub('java version "1.8.0_392"'));
    expect(r).toEqual({ problem: expect.stringContaining('is Java 8;') });
  });

  it('order: options.javaHome, IZZY_DS_JAVA_HOME, JAVA_HOME, PATH', async () => {
    const a = fakeJdk('a');
    const b = fakeJdk('b');
    const c = fakeJdk('c');
    const d = fakeJdk('d');
    const ok = 'openjdk version "21.0.1"';
    const used = async (o: ReturnType<typeof options>, env: NodeJS.ProcessEnv) => {
      const calls: string[] = [];
      await resolveJava(o, env, stub(ok, calls));
      return calls[0]!.split(' ')[0];
    };
    const env = { IZZY_DS_JAVA_HOME: b, JAVA_HOME: c, PATH: join(d, 'bin') };
    expect(await used(options(a), env)).toBe(join(a, 'bin', LAUNCHER));
    expect(await used(options(), env)).toBe(join(b, 'bin', LAUNCHER));
    expect(await used(options(), { JAVA_HOME: c, PATH: join(d, 'bin') })).toBe(join(c, 'bin', LAUNCHER));
    expect(await used(options(), { PATH: join(d, 'bin') })).toBe(join(d, 'bin', LAUNCHER));
  });

  it('a PATH hit that is a symlink resolves to its real path', async () => {
    const real = fakeJdk('real');
    const { symlinkSync } = await import('node:fs');
    mkdirSync(join(tmp, 'pathdir'));
    symlinkSync(join(real, 'bin', LAUNCHER), join(tmp, 'pathdir', 'java'));
    const r = await resolveJava(options(), { PATH: join(tmp, 'pathdir') }, stub('openjdk version "21.0.1"'));
    expect(r).toEqual({ bin: join(real, 'bin', LAUNCHER), major: 21 });
  });

  it('no java, a home without bin/java, and a failing java are problems', async () => {
    expect(await resolveJava(options(), { PATH: join(tmp, 'nothing') }, stub(''))).toEqual({ problem: expect.stringMatching(/21/) });
    expect(await resolveJava(options(join(tmp, 'nohome')), {}, stub(''))).toEqual({ problem: expect.stringContaining('nohome') });
    const home = fakeJdk('broken');
    const failing: Runner = async () => ({ code: 1, stdout: '', stderr: 'boom', timedOut: false, cut: [] });
    expect(await resolveJava(options(home), {}, failing)).toEqual({ problem: expect.any(String) });
  });
});

describe('A02 locating runs nothing, and a configured home is held to the same checks', () => {
  it('locateJava takes no runner and names its source', () => {
    const home = fakeJdk('cfg');
    expect(locateJava(options(home), {})).toEqual({ bin: join(home, 'bin', LAUNCHER), source: 'config' });
    expect(locateJava(options(), { JAVA_HOME: home })).toEqual({ bin: join(home, 'bin', LAUNCHER), source: 'JAVA_HOME' });
  });

  it.skipIf(process.platform === 'win32')('an unusable configured home is an error naming it, never a fall-through', () => {
    const good = fakeJdk('good');
    const bad = fakeJdk('bad');
    chmodSync(join(bad, 'bin', LAUNCHER), 0o644);
    expect(locateJava(options(bad), { JAVA_HOME: good })).toEqual({
      problem: expect.stringMatching(/^platforms\.android\.options\.javaHome is .*bad.* not executable/),
    });
    mkdirSync(join(tmp, 'dirhome', 'bin', LAUNCHER), { recursive: true });
    expect(locateJava(options(join(tmp, 'dirhome')), { JAVA_HOME: good })).toEqual({ problem: expect.stringContaining('is not a file') });
  });

  it('a relative javaHome is refused with the reason', () => {
    fakeJdk('rel');
    expect(locateJava(options('rel'), {})).toEqual({ problem: expect.stringMatching(/javaHome is "rel", a relative path/) });
  });

  it('a relative PATH entry is never searched', () => {
    expect(locateJava(options(), { PATH: 'bin' })).toEqual({ problem: expect.stringMatching(/no java found/) });
  });
});

describe('A14 the version comes from the banner\'s first line', () => {
  it('reads the banner forms', () => {
    expect(javaMajorFromBanner('openjdk version "21.0.5" 2024-10-15\nOpenJDK Runtime Environment')).toBe(21);
    expect(javaMajorFromBanner('java version "1.8.0_392"\n')).toBe(8);
    expect(javaMajorFromBanner('openjdk version "25" 2025-09-16')).toBe(25);
    expect(javaMajorFromBanner('Picked up JAVA_TOOL_OPTIONS: -Xmx1g\nopenjdk version "21.0.5"')).toBe(21);
  });
  it('never takes a version-like text from elsewhere', () => {
    expect(javaMajorFromBanner('Error: something\nopenjdk version "21.0.5"')).toBeNull();
    expect(javaMajorFromBanner('wrapper says version "21"')).toBeNull();
    expect(javaMajorFromBanner('')).toBeNull();
  });
  it('a timed-out probe is a timeout, whatever code it reports', async () => {
    const home = fakeJdk('slow');
    const timedOut: Runner = async () => ({ code: 0, stdout: '', stderr: 'openjdk version "21.0.5"', timedOut: true, cut: [] });
    expect(await resolveJava(options(home), {}, timedOut)).toEqual({ problem: expect.stringContaining('timed out') });
  });
  it('a banner that was cut is not read (issue #107)', async () => {
    const home = fakeJdk('chatty');
    const chatty: Runner = async () => ({ code: 0, stdout: '', stderr: 'openjdk version "21.0.5"', timedOut: false, cut: ['stderr'] });
    expect(await resolveJava(options(home), {}, chatty)).toEqual({ problem: expect.stringMatching(/-version printed more than the 16 MiB izzy-ds keeps/) });
    const elsewhere: Runner = async (...a) => ({ ...(await chatty(...a)), cut: ['stdout'] });
    expect(await resolveJava(options(home), {}, elsewhere)).toMatchObject({ major: 21 });
  });
  it('the banner is read from stderr only', async () => {
    const home = fakeJdk('stdout');
    const onStdout: Runner = async () => ({ code: 0, stdout: 'openjdk version "21.0.5"', stderr: '', timedOut: false, cut: [] });
    expect(await resolveJava(options(home), {}, onStdout)).toEqual({ problem: expect.stringContaining('cannot read a Java version') });
  });
});
