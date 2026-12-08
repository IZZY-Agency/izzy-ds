import { chmodSync, mkdirSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { gradleLaunch } from '../../../src/adapters/android/gradle.js';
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

// The real builds (a deadline, a Kotlin compile) are in gradle.slow.test.ts, run with IZZY_DS_SLOW_TESTS=1.
