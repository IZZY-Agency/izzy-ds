// The guards of scripts/build-native-ios.sh, which deletes a folder. Each case runs a COPY of the script in a temp
// tree, with test-input `uname` and `swift` programs first on PATH: `swift` fails at once, so a run that gets past the
// guards stops right after the delete. Nothing here builds or touches this repository. The real build is
// build-native-ios.e2e.test.ts.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../helpers/temp.js';

const SCRIPT = path.resolve(import.meta.dirname, '../../scripts/build-native-ios.sh');
const SWIFT_STOP = 7;

function write(file: string, text = 'test input\n'): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

/** A temp tree shaped like the repository, as far as the script looks before it builds. */
function tree(): string {
  const root = tempDir('izzy-ds-build-native-');
  mkdirSync(path.join(root, 'scripts'));
  copyFileSync(SCRIPT, path.join(root, 'scripts/build-native-ios.sh'));
  chmodSync(path.join(root, 'scripts/build-native-ios.sh'), 0o755);
  write(path.join(root, 'scripts/write-native-manifest.mjs'));
  write(path.join(root, 'native/ios/IzzyDSSwiftCheck/Package.swift'));
  return root;
}

interface Run { script: string; cwd: string; args?: string[]; os?: string; env?: Record<string, string> }

function run({ script, cwd, args = [], os = 'Darwin', env = {} }: Run) {
  const bin = tempDir('izzy-ds-build-native-bin-');
  chmodSync(write(path.join(bin, 'uname'), `#!/bin/sh\necho ${os}\n`), 0o755);
  chmodSync(write(path.join(bin, 'swift'), `#!/bin/sh\necho "test input swift" >&2\nexit ${SWIFT_STOP}\n`), 0o755);
  return spawnSync(script, args, { cwd, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...env } });
}

describe.skipIf(process.platform === 'win32')('scripts/build-native-ios.sh guards', () => {
  it('removes only native-dist/ios of its own tree, whatever the working directory', () => {
    const root = tree();
    const stale = write(path.join(root, 'native-dist/ios/stale.txt'));
    const kept = [write(path.join(root, 'native-dist/manifest.json')), write(path.join(root, 'native-dist/android/keep.txt'))];
    const elsewhere = tempDir('izzy-ds-build-native-cwd-');
    kept.push(write(path.join(elsewhere, 'native-dist/ios/keep.txt')));

    const result = run({ script: path.join(root, 'scripts/build-native-ios.sh'), cwd: elsewhere, args: ['--no-manifest'] });

    expect(result.status, result.stderr).toBe(SWIFT_STOP);
    expect(existsSync(stale)).toBe(false);
    for (const file of kept) expect(existsSync(file), file).toBe(true);
  });

  it('finds its own tree even when CDPATH names another one', () => {
    const root = tree();
    const stale = write(path.join(root, 'native-dist/ios/stale.txt'));
    const other = tree();
    const keep = write(path.join(other, 'native-dist/ios/keep.txt'));

    const result = run({ script: 'scripts/build-native-ios.sh', cwd: root, env: { CDPATH: other } });

    expect(result.status, result.stderr).toBe(SWIFT_STOP);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(keep)).toBe(true);
  });

  it.each([
    ['native-dist/ios', 'keep.txt'],
    ['native-dist', 'ios/keep.txt'],
  ])('refuses a symbolic link at %s and leaves its target alone', (linked, inside) => {
    const root = tree();
    const target = tempDir('izzy-ds-build-native-target-');
    const keep = write(path.join(target, inside));
    mkdirSync(path.dirname(path.join(root, linked)), { recursive: true });
    symlinkSync(target, path.join(root, linked));

    const result = run({ script: path.join(root, 'scripts/build-native-ios.sh'), cwd: root });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${linked} is a symbolic link`);
    expect(existsSync(keep)).toBe(true);
    expect(lstatSync(path.join(root, linked)).isSymbolicLink()).toBe(true);
  });

  it('refuses a dangling link at native-dist/ios', () => {
    const root = tree();
    mkdirSync(path.join(root, 'native-dist'));
    symlinkSync(path.join(root, 'nowhere'), path.join(root, 'native-dist/ios'));

    const result = run({ script: path.join(root, 'scripts/build-native-ios.sh'), cwd: root });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('is a symbolic link');
    expect(lstatSync(path.join(root, 'native-dist/ios')).isSymbolicLink()).toBe(true);
  });

  it('refuses to run through a link to itself', () => {
    const root = tree();
    const other = tree();
    const keep = write(path.join(other, 'native-dist/ios/keep.txt'));
    const link = path.join(other, 'scripts/linked.sh');
    symlinkSync(path.join(root, 'scripts/build-native-ios.sh'), link);

    const result = run({ script: link, cwd: other });

    expect(result.status).toBe(1);
    expect(existsSync(keep)).toBe(true);
  });

  it('refuses a folder above it that is not the repository', () => {
    const root = tree();
    const lone = tempDir('izzy-ds-build-native-lone-');
    const keep = write(path.join(lone, 'native-dist/ios/keep.txt'));
    mkdirSync(path.join(lone, 'tools'));
    copyFileSync(path.join(root, 'scripts/build-native-ios.sh'), path.join(lone, 'tools/build.sh'));
    chmodSync(path.join(lone, 'tools/build.sh'), 0o755);

    const result = run({ script: path.join(lone, 'tools/build.sh'), cwd: lone });

    expect(result.status).toBe(1);
    expect(existsSync(keep)).toBe(true);
  });

  it.each([[['--no-manifst']], [['--no-manifest', 'extra']], [['']]])('deletes nothing for the arguments %j', (args) => {
    const root = tree();
    const keep = write(path.join(root, 'native-dist/ios/keep.txt'));

    const result = run({ script: path.join(root, 'scripts/build-native-ios.sh'), cwd: root, args });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('usage:');
    expect(existsSync(keep)).toBe(true);
  });

  it('says it needs macOS elsewhere, and deletes nothing', () => {
    const root = tree();
    const keep = write(path.join(root, 'native-dist/ios/keep.txt'));

    const result = run({ script: path.join(root, 'scripts/build-native-ios.sh'), cwd: root, os: 'Linux' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('needs macOS');
    expect(existsSync(keep)).toBe(true);
  });
});
