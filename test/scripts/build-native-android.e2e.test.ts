// The real build of the Android native payload (Plan 6 Tasks 15 and 16): needs a JDK 21 in JAVA_HOME and Gradle's
// dependencies (from Maven Central, or Gradle's own cache), so it runs only on request:
//   IZZY_DS_ANDROID_E2E=1 JAVA_HOME=<JDK 21> npx vitest run test/scripts/build-native-android.e2e.test.ts
// It builds in two disposable git checkouts (this working tree's tracked files, each in its own temp folder), so it
// never touches this repository's native-dist/ or build folders, and proves the JARs are reproducible: the same bytes
// from two builds in one checkout and from a checkout at another path. An interrupted run can leave those folders
// behind; their paths are printed first. With IZZY_DS_ANDROID_PAYLOAD=1 (ci.yml's android-native job) the bytes must also
// be those of the two JARs in this repository's native-dist/android, which it reads and never changes. Each build is a cold Gradle build of both engines: a minute or more.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { rulesJarPath, type Engine } from '../../src/adapters/android/tools.js';
import { androidPayload } from '../helpers/android-payload.js';
import { tempDir } from '../helpers/temp.js';

const SOURCE = path.resolve(import.meta.dirname, '../..');
const ON_REQUEST = process.platform !== 'win32' && process.env.IZZY_DS_ANDROID_E2E === '1';

// asked for but not provisioned: a failure, never a silent skip (E13 of PR #123)
describe.runIf(ON_REQUEST && (process.env.JAVA_HOME ?? '') === '')('scripts/build-native-android.mjs, the real build: provisioning', () => {
  it('JAVA_HOME names the JDK the build needs', () => {
    throw new Error('IZZY_DS_ANDROID_E2E=1 asks for the real build, but JAVA_HOME is not set; set it to a JDK 21');
  });
});
const BUILD_MS = 900_000;

// a git hook's variables would point git, and the script, at another repository
const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => !e[0].startsWith('GIT_') && e[1] !== undefined));
const git = (cwd: string, args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** A new checkout of this working tree's tracked files (as they are on disk), at a fresh temp path. */
function checkout(): string {
  const root = realpathSync(tempDir('izzy-ds-android-e2e-'));
  console.info(`build-native-android e2e checkout: ${root}`);
  for (const f of git(SOURCE, ['ls-files', '-z']).split('\0').filter((x) => x !== '')) {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    try {
      copyFileSync(path.join(SOURCE, f), path.join(root, f));
    } catch {
      // tracked in the index but deleted on disk: not part of the tree being built
    }
  }
  git(root, ['init', '-q']);
  git(root, ['add', '-A']);
  return root;
}

function build(root: string): Record<string, string> {
  const r = spawnSync(process.execPath, ['scripts/build-native-android.mjs', '--no-manifest'], { cwd: root, env, encoding: 'utf8', timeout: BUILD_MS, maxBuffer: 64 * 1024 * 1024 });
  expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
  const digest = (f: string) => createHash('sha256').update(readFileSync(path.join(root, 'native-dist/android', f))).digest('hex');
  return { v1: digest('izzy-ds-detekt-rules-v1.jar'), v2: digest('izzy-ds-detekt-rules-v2.jar') };
}

describe.runIf(ON_REQUEST && (process.env.JAVA_HOME ?? '') !== '')('scripts/build-native-android.mjs, the real build (IZZY_DS_ANDROID_E2E=1)', () => {
  const made: string[] = [];
  afterAll(() => {
    for (const d of made) rmSync(d, { recursive: true, force: true });
  });

  it('gives the same JAR bytes from two builds and from a checkout at another path', async () => {
    const payload = androidPayload(process.env); // first: a wrong value stops here, not after three builds
    const a = checkout();
    const b = checkout();
    made.push(a, b);
    const first = build(a);
    const second = build(a);
    const elsewhere = build(b);
    console.info(JSON.stringify({ first, second, elsewhere }));
    expect(second).toEqual(first);
    expect(elsewhere).toEqual(first);
    // ci.yml's android-native job: these are also the bytes it unpacked, as native-dist/manifest.json verifies them
    if (payload) {
      const shipped = async (e: Engine) => createHash('sha256').update(readFileSync(await rulesJarPath(e))).digest('hex');
      expect({ v1: await shipped('v1'), v2: await shipped('v2') }).toEqual(first);
    }
  }, 3 * BUILD_MS);
});
