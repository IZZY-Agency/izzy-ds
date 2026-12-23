// The guards of scripts/build-native-android.mjs, which deletes a folder. Each case runs a COPY of the script in a temp
// git checkout, with a test-input `gradlew` (a shell script that records its arguments and JAVA_HOME and writes stand-in
// JARs, or fails with GRADLE_STOP), a test-input manifest script and a test-input JDK folder. Nothing here builds or
// touches this repository; the real build is build-native-android.e2e.test.ts. Runs on macOS and Linux (CI's ubuntu
// job); Windows is refused by the script itself.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { kitFiles } from '../../src/adapters/android/kit-catalog.js';
import { tempDir } from '../helpers/temp.js';

const REPO = path.resolve(import.meta.dirname, '../..');
const SCRIPT = path.join(REPO, 'scripts/build-native-android.mjs');
const KIT = 'native/android/kit';
const GRADLE_STOP = 7;
const MANIFEST_STOP = 5;

function write(file: string, text = 'test input\n'): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

// a git hook's variables would point git at another repository
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') && name !== 'JAVA_HOME'));
const git = (root: string, args: string[]) => execFileSync('git', ['-c', 'core.excludesFile=/dev/null', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: root, encoding: 'utf8', env: cleanEnv() }).trim();

/**
 * Test-input gradlew: appends its arguments and JAVA_HOME to gradle.log in its folder; with `fail`, exits GRADLE_STOP;
 * with `jars: false`, writes nothing; else writes one stand-in JAR per engine where the real build puts it.
 */
function gradlew({ fail = false, jars = true } = {}): string {
  const write = jars ? 'for e in v1 v2; do mkdir -p "detekt-$e/build/libs"; echo "test input jar $e" > "detekt-$e/build/libs/izzy-ds-detekt-rules-$e.jar"; done\n' : '';
  return `#!/bin/sh\ncd "$(dirname "$0")"\necho "$* JAVA_HOME=$JAVA_HOME" >> gradle.log\n${fail ? `exit ${GRADLE_STOP}\n` : write}exit 0\n`;
}

/** A tree shaped like the repository, as far as the script reads it; `kit` copies this repository's tracked kit files. */
function tree(o: { gradle?: string; manifest?: string; kit?: 'real' | 'small' } = {}): string {
  const root = realpathSync(tempDir('izzy-ds-build-android-'));
  mkdirSync(path.join(root, 'scripts'));
  copyFileSync(SCRIPT, path.join(root, 'scripts/build-native-android.mjs'));
  write(path.join(root, 'scripts/write-native-manifest.mjs'), o.manifest ?? "import { writeFileSync } from 'node:fs';\nwriteFileSync('native-dist/manifest.json', '{}\\n'); // test input\n");
  chmodSync(write(path.join(root, 'native/android/gradlew'), o.gradle ?? gradlew()), 0o755);
  write(path.join(root, 'native/android/external-tools.json'), '[] \n');
  if ((o.kit ?? 'small') === 'real') {
    const tracked = execFileSync('git', ['ls-files', '-z', '--', KIT], { cwd: REPO, encoding: 'utf8', env: cleanEnv() }).split('\0').filter((f) => f !== '');
    for (const f of tracked) {
      mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      copyFileSync(path.join(REPO, f), path.join(root, f));
    }
  } else {
    write(path.join(root, KIT, 'kit-files.json'), '["settings.gradle.kts","kit-files.json","src/main/**"]\n');
    write(path.join(root, KIT, 'settings.gradle.kts'));
    write(path.join(root, KIT, 'src/main/kotlin/Plugin.kt'));
    write(path.join(root, KIT, 'src/test/kotlin/PluginTest.kt'));
  }
  write(path.join(root, 'compat.json'), '{"tools":{"java":"21"}}\n'); // test input: the JDK the build needs
  writeFileSync(path.join(root, '.gitignore'), 'native-dist/\nbuild/\ngradle.log\n');
  git(root, ['init', '-q']);
  git(root, ['add', '-A', '--', 'scripts', 'native', '.gitignore', 'compat.json']);
  return root;
}

/** Test input: a JDK folder whose bin/java reports `spec` as java.specification.version, as `java -XshowSettings:properties -version` does. */
function jdk(spec = '21', mode = 0o755): string {
  const home = realpathSync(tempDir('izzy-ds-build-android-jdk-'));
  chmodSync(write(path.join(home, 'bin/java'), `#!/bin/sh\necho "    java.specification.version = ${spec}" >&2\necho 'openjdk version "${spec}"' >&2\nexit 0\n`), mode);
  return home;
}

function run(root: string, o: { args?: string[]; cwd?: string; javaHome?: string | null; env?: Record<string, string> } = {}) {
  const env: Record<string, string> = { ...(cleanEnv() as Record<string, string>), ...o.env };
  if (o.javaHome !== null) env.JAVA_HOME = o.javaHome ?? jdk();
  return spawnSync(process.execPath, [path.join(root, 'scripts/build-native-android.mjs'), ...(o.args ?? [])], { cwd: o.cwd ?? root, encoding: 'utf8', env });
}

/** Every path under `root` (folders end in /), but .git and native-dist/android. */
function snapshot(root: string, rel = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(path.join(root, rel)).sort()) {
    const r = rel === '' ? name : `${rel}/${name}`;
    if (r === '.git' || r === 'native-dist/android') continue;
    if (lstatSync(path.join(root, r)).isDirectory()) out.push(`${r}/`, ...snapshot(root, r));
    else out.push(`${r} ${readFileSync(path.join(root, r), 'utf8').length}`);
  }
  return out;
}
const gradleLog = (root: string) => readFileSync(path.join(root, 'native/android/gradle.log'), 'utf8');
const outIn = (root: string) => path.join(root, 'native-dist/android');

describe.skipIf(process.platform === 'win32')('scripts/build-native-android.mjs', () => {
  it('builds both JARs with --no-daemon and the named JDK, and ships the tracked kit files kit-files.json matches', () => {
    const root = tree();
    write(path.join(root, KIT, 'src/main/kotlin/Untracked.kt')); // test input: not tracked, never shipped
    write(path.join(root, KIT, 'src/main/build/out.class')); // test input: ignored build output
    const home = jdk();
    const r = run(root, { javaHome: home });
    expect(r.status, r.stderr).toBe(0);
    expect(gradleLog(root).trim()).toBe(`-p native/android :detekt-v1:jar :detekt-v2:jar --no-daemon JAVA_HOME=${home}`);
    const shipped = execFileSync('find', ['.', '-type', 'f'], { cwd: outIn(root), encoding: 'utf8' }).trim().split('\n').sort();
    expect(shipped).toEqual(['./external-tools.json', './izzy-ds-detekt-rules-v1.jar', './izzy-ds-detekt-rules-v2.jar', './kit/kit-files.json', './kit/settings.gradle.kts', './kit/src/main/kotlin/Plugin.kt']);
    expect(readFileSync(path.join(outIn(root), 'izzy-ds-detekt-rules-v2.jar'), 'utf8')).toBe('test input jar v2\n');
    expect(existsSync(path.join(root, 'native-dist/manifest.json'))).toBe(true);
  });

  it('ships exactly the files the kit\'s own reader (kitFiles) lists from this repository\'s kit', async () => {
    const root = tree({ kit: 'real' });
    const r = run(root, { args: ['--no-manifest'] });
    expect(r.status, r.stderr).toBe(0);
    const shipped = execFileSync('find', ['.', '-type', 'f'], { cwd: path.join(outIn(root), 'kit'), encoding: 'utf8' }).trim().split('\n').map((f) => f.slice(2)).sort();
    expect(shipped).toEqual(await kitFiles(path.join(REPO, KIT)));
  });

  it('removes only native-dist/android of its own tree, whatever the working directory', () => {
    const root = tree({ gradle: gradlew({ fail: true }) });
    const stale = write(path.join(outIn(root), 'stale.txt'));
    const kept = [write(path.join(root, 'native-dist/manifest.json')), write(path.join(root, 'native-dist/ios/keep.txt'))];
    const elsewhere = realpathSync(tempDir('izzy-ds-build-android-cwd-'));
    kept.push(write(path.join(elsewhere, 'native-dist/android/keep.txt')));
    const r = run(root, { cwd: elsewhere, args: ['--no-manifest'] });
    expect(r.status, r.stderr).toBe(GRADLE_STOP);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(outIn(root))).toBe(false);
    for (const f of kept) expect(existsSync(f), f).toBe(true);
  });

  it('a JAR an earlier build left is never shipped when the jar task writes none', () => {
    const root = tree({ gradle: gradlew({ jars: false }) });
    write(path.join(root, 'native/android/detekt-v1/build/libs/izzy-ds-detekt-rules-v1.jar'), 'old\n');
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('wrote no native/android/detekt-v1/build/libs/izzy-ds-detekt-rules-v1.jar');
    expect(existsSync(outIn(root))).toBe(false);
  });

  it('a failing manifest step exits with its status and leaves no native-dist/android', () => {
    const root = tree({ manifest: `process.exit(${MANIFEST_STOP}); // test input\n` });
    const r = run(root);
    expect(r.status, r.stderr).toBe(MANIFEST_STOP);
    expect(existsSync(outIn(root))).toBe(false);
  });

  it('--no-manifest writes nothing outside native-dist/android but Gradle\'s own build state', () => {
    const root = tree();
    write(path.join(root, 'native-dist/manifest.json'), 'before\n');
    const before = snapshot(root);
    const r = run(root, { args: ['--no-manifest'] });
    expect(r.status, r.stderr).toBe(0);
    const isBuildState = (p: string) => /^native\/android\/(gradle\.log|detekt-v[12]\/)/.test(p);
    expect(snapshot(root).filter((p) => !isBuildState(p))).toEqual(before.filter((p) => !isBuildState(p)));
    expect(readFileSync(path.join(root, 'native-dist/manifest.json'), 'utf8')).toBe('before\n');
    expect(existsSync(path.join(outIn(root), 'izzy-ds-detekt-rules-v1.jar'))).toBe(true);
  });

  it.each([
    ['native-dist/android', 'keep.txt'],
    ['native-dist', 'android/keep.txt'],
    ['native/android/detekt-v1/build', 'libs/izzy-ds-detekt-rules-v1.jar'],
    // E08 of PR #123: Gradle's own state paths
    ['native/android/.gradle', 'keep.txt'],
    ['native/android/.kotlin', 'keep.txt'],
    ['native/android/build', 'keep.txt'],
    ['native/android/detekt-v2/build', 'keep.txt'],
  ])('refuses a symbolic link at %s, deletes nothing and leaves its target alone', (linked, inside) => {
    const root = tree();
    const target = realpathSync(tempDir('izzy-ds-build-android-target-'));
    const keep = write(path.join(target, inside));
    mkdirSync(path.dirname(path.join(root, linked)), { recursive: true });
    symlinkSync(target, path.join(root, linked));
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`${linked} is a symbolic link`);
    expect(existsSync(keep)).toBe(true);
    expect(existsSync(path.join(root, 'native/android/gradle.log'))).toBe(false);
  });

  it('refuses to run where its folder is not the top of a git checkout that tracks it, and deletes nothing', () => {
    const untracked = tree();
    git(untracked, ['rm', '-q', '--cached', 'scripts/build-native-android.mjs']);
    const nested = realpathSync(tempDir('izzy-ds-build-android-outer-'));
    git(nested, ['init', '-q']);
    const inner = path.join(nested, 'inner');
    cpSync(tree(), inner, { recursive: true });
    rmSync(path.join(inner, '.git'), { recursive: true }); // inner is now a folder of the outer checkout
    for (const [root, why] of [[untracked, 'git does not track scripts/build-native-android.mjs'], [inner, 'is not the top of a git checkout']] as const) {
      const stale = write(path.join(outIn(root), 'stale.txt'));
      const r = run(root);
      expect(r.status, root).toBe(1);
      expect(r.stderr).toContain(why);
      expect(existsSync(stale)).toBe(true);
    }
  });

  it('a hook\'s GIT_DIR naming another checkout does not change which tree it proves', () => {
    const root = tree();
    const other = tree();
    const r = spawnSync(process.execPath, [path.join(root, 'scripts/build-native-android.mjs'), '--no-manifest'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...(cleanEnv() as Record<string, string>), JAVA_HOME: jdk(), GIT_DIR: path.join(other, '.git'), GIT_WORK_TREE: other },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(path.join(outIn(root), 'izzy-ds-detekt-rules-v1.jar'))).toBe(true);
    expect(existsSync(outIn(other))).toBe(false);
  });

  it.each([
    ['no JAVA_HOME', null],
    ['a JAVA_HOME without bin/java', '/test-input/no-jdk'],
    // E12 of PR #123
    ['a bin/java that is not executable', () => jdk('21', 0o644)],
    ['a JDK 17', () => jdk('17')],
  ] as const)('%s: refused before anything is deleted', (_name, javaHome) => {
    const root = tree();
    const stale = write(path.join(outIn(root), 'stale.txt'));
    const r = run(root, { javaHome: typeof javaHome === 'function' ? javaHome() : javaHome });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('JAVA_HOME must name a JDK 21');
    expect(existsSync(stale)).toBe(true);
    expect(existsSync(path.join(root, 'native/android/gradle.log'))).toBe(false);
  });

  it('E07: a scripts folder that links into another checkout is refused, and that checkout\'s output survives', () => {
    const a = tree();
    const b = tree();
    const staleB = write(path.join(outIn(b), 'stale.txt'));
    rmSync(path.join(a, 'scripts'), { recursive: true });
    symlinkSync(path.join(b, 'scripts'), path.join(a, 'scripts'));
    const r = run(a);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('scripts is a symbolic link');
    expect(existsSync(staleB)).toBe(true);
    expect(existsSync(path.join(b, 'native/android/gradle.log'))).toBe(false);
  });

  it('G08: invoked through a linked parent folder, every later read, deletion and launch uses the canonical checkout', () => {
    // test input: gradlew and the manifest script record the path they were started by
    const root = tree({
      gradle: `#!/bin/sh\necho "$0" > "$(dirname "$0")/argv0.log"\n${gradlew().split('\n').slice(1).join('\n')}`,
      manifest: "import { mkdirSync, writeFileSync } from 'node:fs';\nmkdirSync('native-dist', { recursive: true });\nwriteFileSync('native-dist/manifest.json', '{}\\n');\nwriteFileSync('native-dist/argv1.log', process.argv[1]); // test input\n",
    });
    const linkParent = path.join(realpathSync(tempDir('izzy-ds-build-android-link-')), 'parent');
    symlinkSync(path.dirname(root), linkParent);
    const viaLink = path.join(linkParent, path.basename(root));
    const r = run(viaLink, { cwd: viaLink });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(path.join(root, 'native/android/argv0.log'), 'utf8').trim()).toBe(path.join(root, 'native/android/gradlew'));
    expect(readFileSync(path.join(root, 'native-dist/argv1.log'), 'utf8')).toBe(path.join(root, 'scripts/write-native-manifest.mjs'));
  });

  it('G09: a Java launcher that ignores SIGTERM is killed at the probe\'s deadline: a refusal, and the older output untouched', () => {
    const root = tree();
    const old = write(path.join(outIn(root), 'old.txt'));
    // test input: a launcher that ignores SIGTERM (kept across exec) and would sleep for 30 s
    const home = realpathSync(tempDir('izzy-ds-build-android-jdk-hang-'));
    chmodSync(write(path.join(home, 'bin/java'), "#!/bin/sh\ntrap '' TERM\nexec sleep 30\n"), 0o755);
    const start = performance.now();
    const r = run(root, { javaHome: home, env: { IZZY_DS_BUILD_JAVA_PROBE_MS: '500' } });
    expect(performance.now() - start).toBeLessThan(15_000);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('did not report its version');
    expect(existsSync(old)).toBe(true);
    expect(existsSync(path.join(root, 'native/android/gradle.log'))).toBe(false);
  }, 60_000);

  it('E09: kit-files.json must be a tracked regular file, not a link, and must itself ship', () => {
    const linked = tree();
    const elsewhere = realpathSync(tempDir('izzy-ds-build-android-catalog-'));
    write(path.join(elsewhere, 'kit-files.json'), '["settings.gradle.kts","src/main/**"]\n'); // test input: omits itself
    rmSync(path.join(linked, KIT, 'kit-files.json'));
    symlinkSync(path.join(elsewhere, 'kit-files.json'), path.join(linked, KIT, 'kit-files.json'));
    const untracked = tree();
    git(untracked, ['rm', '-q', '--cached', `${KIT}/kit-files.json`]);
    const omitted = tree();
    write(path.join(omitted, KIT, 'kit-files.json'), '["settings.gradle.kts","src/main/**"]\n');
    git(omitted, ['add', '--', `${KIT}/kit-files.json`]);
    for (const [root, why] of [[linked, `${KIT}/kit-files.json is not a regular file`], [untracked, `git does not track ${KIT}/kit-files.json`], [omitted, 'kit-files.json must match itself']] as const) {
      const stale = write(path.join(outIn(root), 'stale.txt'));
      const r = run(root);
      expect(r.status, why).toBe(1);
      expect(r.stderr).toContain(why);
      expect(existsSync(stale)).toBe(true);
    }
  });

  it('E10: a tracked hidden file under src/main is selected as the kit\'s own reader selects it (not shipped)', async () => {
    const root = tree();
    write(path.join(root, KIT, 'src/main/.notes'));
    write(path.join(root, KIT, 'src/main/.hidden/Hidden.kt'));
    git(root, ['add', '--', KIT]);
    const r = run(root, { args: ['--no-manifest'] });
    expect(r.status, r.stderr).toBe(0);
    const shipped = execFileSync('find', ['.', '-type', 'f'], { cwd: path.join(outIn(root), 'kit'), encoding: 'utf8' }).trim().split('\n').map((f) => f.slice(2)).sort();
    expect(shipped).toEqual(await kitFiles(path.join(root, KIT)));
    expect(shipped).not.toContain('src/main/.notes');
  });

  it('E11: a checkout whose folder name ends in a space builds', () => {
    const parent = realpathSync(tempDir('izzy-ds-build-android-space-'));
    const root = path.join(parent, 'checkout ');
    cpSync(tree(), root, { recursive: true });
    const r = run(root, { args: ['--no-manifest'] });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(path.join(outIn(root), 'izzy-ds-detekt-rules-v1.jar'))).toBe(true);
  });

  it('a missing kit-files.json, a glob that matches no tracked file, or a tracked link in the kit: refused before anything is deleted', () => {
    const missing = tree();
    git(missing, ['rm', '-q', '-f', `${KIT}/kit-files.json`]);
    const nothing = tree();
    write(path.join(nothing, KIT, 'kit-files.json'), '["settings.gradle.kts","kit-files.json","src/main/**","sources/**"]\n');
    git(nothing, ['add', '--', `${KIT}/kit-files.json`]);
    const linked = tree();
    symlinkSync('Plugin.kt', path.join(linked, KIT, 'src/main/kotlin/Link.kt'));
    git(linked, ['add', '--', `${KIT}/src/main/kotlin/Link.kt`]);
    for (const [root, why] of [[missing, 'kit-files.json'], [nothing, 'glob sources/** matches no tracked file'], [linked, 'src/main/kotlin/Link.kt is a symbolic link in git']] as const) {
      const stale = write(path.join(outIn(root), 'stale.txt'));
      const r = run(root);
      expect(r.status, why).toBe(1);
      expect(r.stderr).toContain(why);
      expect(existsSync(stale)).toBe(true);
    }
  });

  // The release's pack job (review 1 of PR #184): what the archive held is compared with what the build writes, by the
  // build's own list, so a file lost on the way is refused before the manifest records what is left.
  describe('--check', () => {
    const check = (root: string) => run(root, { args: ['--check'], javaHome: null });
    const built = () => {
      const root = tree({ kit: 'real' });
      const r = run(root, { args: ['--no-manifest'] });
      expect(r.status, r.stderr).toBe(0);
      return root;
    };

    it('accepts what the build wrote, needs no JDK, runs no Gradle and changes nothing', () => {
      const root = built();
      const before = [snapshot(root), snapshot(outIn(root))];
      const r = check(root);
      expect(r.status, r.stderr).toBe(0);
      expect([snapshot(root), snapshot(outIn(root))]).toEqual(before);
    });

    const broken: [string, (out: string) => void, string][] = [
      ['a missing JAR', (out) => rmSync(path.join(out, 'izzy-ds-detekt-rules-v2.jar')), 'izzy-ds-detekt-rules-v2.jar is missing'],
      ['an empty JAR', (out) => writeFileSync(path.join(out, 'izzy-ds-detekt-rules-v1.jar'), ''), 'izzy-ds-detekt-rules-v1.jar is empty'],
      ['a missing kit file', (out) => rmSync(path.join(out, 'kit/src/main/kotlin/agency/izzy/ds/gradle/LintAudit.kt')), 'LintAudit.kt is missing'],
      ['a missing tool list', (out) => rmSync(path.join(out, 'external-tools.json')), 'external-tools.json is missing'],
      ['a kit file that differs from the checkout', (out) => writeFileSync(path.join(out, 'kit/build.gradle.kts'), '// test input\n'), 'kit/build.gradle.kts differs'],
      ['a file the build does not write', (out) => void write(path.join(out, 'kit/extra.txt')), 'kit/extra.txt is not'],
      ['a link', (out) => symlinkSync('build.gradle.kts', path.join(out, 'kit/link.kts')), 'kit/link.kts is not'],
      ['no folder at all', (out) => rmSync(out, { recursive: true }), 'native-dist/android'],
    ];
    it.each(broken)('refuses %s, naming it, and deletes nothing', (_what, breakIt, names) => {
      const root = built();
      breakIt(outIn(root));
      const before = existsSync(outIn(root)) ? snapshot(outIn(root)) : null;
      const r = check(root);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(names);
      expect(existsSync(outIn(root)) ? snapshot(outIn(root)) : null).toEqual(before);
    });
  });

  it('an unknown argument is a usage error (2) and changes nothing', () => {
    const root = tree();
    const stale = write(path.join(outIn(root), 'stale.txt'));
    const r = run(root, { args: ['--manifest-only'] });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('usage:');
    expect(existsSync(stale)).toBe(true);
  });
});
