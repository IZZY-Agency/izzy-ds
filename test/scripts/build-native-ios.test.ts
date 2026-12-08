// The guards of scripts/build-native-ios.sh, which deletes a folder. Each case runs a COPY of the script in a temp git
// checkout, under /bin/bash (3.2 on macOS), with test-input `uname`, `swift` and `lipo` programs first on PATH. By
// default `swift` fails at once, so a run that gets past the guards stops right after the delete; `build: 'ok'` lets it
// reach the copy step. Nothing here builds or touches this repository. The real build is build-native-ios.e2e.test.ts.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../helpers/temp.js';

const SCRIPT = path.resolve(import.meta.dirname, '../../scripts/build-native-ios.sh');
const KIT = 'native/ios/IzzyDSTestKit';
const SWIFT_STOP = 7;

function write(file: string, text = 'test input\n'): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

function program(file: string, text: string): string {
  chmodSync(write(file, text), 0o755);
  return file;
}

// a git hook's variables would point these at another repository
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
const git = (root: string, args: string[], input?: string) =>
  execFileSync('git', ['-c', 'core.excludesFile=/dev/null', ...args], { cwd: root, encoding: 'utf8', env: cleanEnv(), ...(input === undefined ? {} : { input }) }).trim();

/** The files of a tree shaped like the repository, as far as the script reads it. Not a git checkout yet. */
function files(parent = tempDir('izzy-ds-build-native-'), name?: string): string {
  const root = name === undefined ? parent : path.join(parent, name);
  mkdirSync(path.join(root, 'scripts'), { recursive: true });
  copyFileSync(SCRIPT, path.join(root, 'scripts/build-native-ios.sh'));
  chmodSync(path.join(root, 'scripts/build-native-ios.sh'), 0o755);
  write(path.join(root, 'scripts/write-native-manifest.mjs'), 'process.exit(0); // test input\n');
  write(path.join(root, 'native/ios/IzzyDSSwiftCheck/Package.swift'));
  write(path.join(root, 'native/ios/rules.json'));
  write(path.join(root, KIT, 'Package.swift'));
  write(path.join(root, KIT, 'Sources/Kit/Kit.swift'));
  write(path.join(root, KIT, 'Tests/KitTests/Tests.swift'));
  return root;
}

function track(root: string): string {
  git(root, ['init', '-q']);
  git(root, ['add', '-A', '--', 'scripts', 'native']);
  return root;
}

const tree = (parent?: string, name?: string) => track(files(parent, name));
const scriptIn = (root: string) => path.join(root, 'scripts/build-native-ios.sh');
const staleIn = (root: string) => write(path.join(root, 'native-dist/ios/stale.txt'));

/**
 * A PATH folder with the stand-ins; `swift` fails unless `build` is 'ok'. `archs` is what `lipo -archs` prints of the
 * joined checker; null makes it fail, as lipo does on a file it cannot read.
 */
function standIns({ os = 'Darwin', build = 'fail' as 'fail' | 'ok', lipoExit = 0, archs = 'x86_64 arm64' as string | null } = {}): string {
  const bin = tempDir('izzy-ds-build-native-bin-');
  program(path.join(bin, 'uname'), `#!/bin/sh\necho ${os}\n`);
  program(path.join(bin, 'swift'), build === 'fail'
    ? `#!/bin/sh\necho "test input swift" >&2\nexit ${SWIFT_STOP}\n`
    : `#!/bin/sh\nfor a in "$@"; do if [ "$a" = --show-bin-path ]; then echo /test-input/bin; fi; done\n`);
  const answer = archs === null ? 'echo "test input lipo: not a binary" >&2; exit 1' : `echo "${archs}"; exit 0`;
  program(path.join(bin, 'lipo'), `#!/bin/sh\nif [ "$1" = -archs ]; then ${answer}; fi\necho "test input binary" > "$3"\nexit ${lipoExit}\n`);
  return bin;
}

interface Run { script: string; cwd: string; args?: string[]; env?: Record<string, string>; bin?: string; path?: string }

function run({ script, cwd, args = [], env = {}, bin = standIns(), path: only }: Run) {
  return spawnSync('/bin/bash', [script, ...args], { cwd, encoding: 'utf8', env: { ...cleanEnv(), PATH: only ?? `${bin}:${process.env.PATH}`, ...env } });
}

describe.skipIf(process.platform === 'win32')('scripts/build-native-ios.sh guards', () => {
  it('removes only native-dist/ios of its own tree, whatever the working directory', () => {
    const root = tree();
    const stale = write(path.join(root, 'native-dist/ios/stale.txt'));
    const kept = [write(path.join(root, 'native-dist/manifest.json')), write(path.join(root, 'native-dist/android/keep.txt'))];
    const elsewhere = tempDir('izzy-ds-build-native-cwd-');
    kept.push(write(path.join(elsewhere, 'native-dist/ios/keep.txt')));

    const result = run({ script: scriptIn(root), cwd: elsewhere, args: ['--no-manifest'] });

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

    const result = run({ script: scriptIn(root), cwd: root });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${linked} is a symbolic link`);
    expect(existsSync(keep)).toBe(true);
    expect(lstatSync(path.join(root, linked)).isSymbolicLink()).toBe(true);
  });

  it('refuses a dangling link at native-dist/ios', () => {
    const root = tree();
    mkdirSync(path.join(root, 'native-dist'));
    symlinkSync(path.join(root, 'nowhere'), path.join(root, 'native-dist/ios'));

    const result = run({ script: scriptIn(root), cwd: root });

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

  it.each([[['--no-manifst']], [['--no-manifest', 'extra']], [['']]])('deletes nothing for the arguments %j', (args) => {
    const root = tree();
    const keep = write(path.join(root, 'native-dist/ios/keep.txt'));

    const result = run({ script: scriptIn(root), cwd: root, args });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('usage:');
    expect(existsSync(keep)).toBe(true);
  });

  it('says it needs macOS elsewhere, and deletes nothing', () => {
    const root = tree();
    const keep = write(path.join(root, 'native-dist/ios/keep.txt'));

    const result = run({ script: scriptIn(root), cwd: root, bin: standIns({ os: 'Linux' }) });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('needs macOS');
    expect(existsSync(keep)).toBe(true);
  });

  it.each(['native/ios/IzzyDSSwiftCheck/Package.swift', 'scripts/write-native-manifest.mjs'])('refuses a checkout without %s', (marker) => {
    const root = tree();
    rmSync(path.join(root, marker));
    const stale = staleIn(root);

    const result = run({ script: scriptIn(root), cwd: root });

    expect(result.status).toBe(1);
    expect(existsSync(stale)).toBe(true);
  });

  it('B02: does not need dirname to find its tree', () => {
    const root = tree();
    const stale = staleIn(root);
    const bin = standIns();
    program(path.join(bin, 'dirname'), '#!/bin/sh\nexit 1\n');

    const result = run({ script: scriptIn(root), cwd: root, bin });

    expect(result.status, result.stderr).toBe(SWIFT_STOP);
    expect(existsSync(stale)).toBe(false);
  });

  it('B02: refuses a checkout path that holds a newline, and leaves its neighbour alone', () => {
    const parent = tempDir('izzy-ds-build-native-newline-');
    const neighbour = tree(parent, 'checkout');
    const odd = tree(parent, 'checkout\n');
    const kept = [staleIn(neighbour), staleIn(odd)];

    const result = run({ script: scriptIn(odd), cwd: odd });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('newline');
    for (const file of kept) expect(existsSync(file), JSON.stringify(file)).toBe(true);
  });

  it('B03: deletes nothing for a copy beside the marker files in a folder that is no git checkout', () => {
    const root = files();
    const stale = staleIn(root);

    const result = run({ script: scriptIn(root), cwd: root, env: { GIT_CEILING_DIRECTORIES: path.dirname(realpathSync(root)) } });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('git checkout');
    expect(existsSync(stale)).toBe(true);
  });

  it('B03: deletes nothing in a folder that is only inside a git checkout, not its top', () => {
    const outer = tempDir('izzy-ds-build-native-outer-');
    const inner = files(outer, 'inner');
    git(outer, ['init', '-q']);
    git(outer, ['add', '-A']);
    const stale = staleIn(inner);

    const result = run({ script: scriptIn(inner), cwd: inner });

    expect(result.status).toBe(1);
    expect(existsSync(stale)).toBe(true);
  });

  it('B03: deletes nothing when git does not track the script', () => {
    const root = files();
    git(root, ['init', '-q']);
    git(root, ['add', '--', 'native']);
    const stale = staleIn(root);

    const result = run({ script: scriptIn(root), cwd: root });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('does not track');
    expect(existsSync(stale)).toBe(true);
  });

  it.each(['by its path', 'from inside it'])('B03: refuses a scripts folder that is a link to another checkout, run %s', (how) => {
    const other = tree();
    const root = tree();
    rmSync(path.join(root, 'scripts'), { recursive: true });
    symlinkSync(path.join(other, 'scripts'), path.join(root, 'scripts'));
    const kept = [staleIn(other), staleIn(root)];
    const linked = path.join(root, 'scripts');

    const result = how === 'by its path'
      ? run({ script: scriptIn(root), cwd: root })
      : run({ script: 'build-native-ios.sh', cwd: linked, env: { PWD: linked } }); // PWD as a shell that cd'd there has it

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('is a symbolic link');
    for (const file of kept) expect(existsSync(file), file).toBe(true);
  });

  it.each(['relative', 'absolute'])('runs when called with a %s path', (kind) => {
    const root = tree();
    const stale = staleIn(root);

    const result = kind === 'relative'
      ? run({ script: 'scripts/build-native-ios.sh', cwd: root })
      : run({ script: scriptIn(root), cwd: tempDir('izzy-ds-build-native-cwd-') });

    expect(result.status, result.stderr).toBe(SWIFT_STOP);
    expect(existsSync(stale)).toBe(false);
  });

  it('B04: refuses to be sourced, and leaves the caller shell as it was', () => {
    const root = tree();
    const stale = staleIn(root);
    const caller = 'if . "$1"; then echo "sourced ok"; else echo "refused $?"; fi; case $- in *e*|*u*) echo changed ;; *) echo unchanged ;; esac; shopt -qo pipefail && echo pipefail; true';

    const result = spawnSync('/bin/bash', ['-c', caller, 'caller', scriptIn(root)], { cwd: root, encoding: 'utf8', env: { ...cleanEnv(), PATH: `${standIns()}:${process.env.PATH}` } });

    expect(result.stdout).toBe('refused 1\nunchanged\n');
    expect(result.stderr).toContain('do not source');
    expect(existsSync(stale)).toBe(true);
  });

  /** A run that builds with the stand-ins and gets to the end. */
  const fullRun = (root: string, options: Partial<Run> = {}) => run({ script: scriptIn(root), cwd: root, bin: standIns({ build: 'ok' }), ...options });
  const shippedKit = (root: string, rel: string) => path.join(root, 'native-dist/ios/IzzyDSTestKit', rel);

  it('copies the tracked kit files without Tests/', () => {
    const root = tree();

    const result = fullRun(root);

    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(shippedKit(root, 'Sources/Kit/Kit.swift'))).toBe(true);
    expect(existsSync(shippedKit(root, 'Tests'))).toBe(false);
    expect(existsSync(path.join(root, 'native-dist/ios/rules.json'))).toBe(true);
  });

  it('B05: reads its own checkout\'s index whatever git variables it inherits', () => {
    const root = tree();
    const other = tree();
    git(other, ['rm', '-q', '--cached', `${KIT}/Sources/Kit/Kit.swift`]);

    const result = fullRun(root, { env: { GIT_DIR: path.join(other, '.git'), GIT_WORK_TREE: other, GIT_INDEX_FILE: path.join(other, '.git/index') } });

    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(shippedKit(root, 'Sources/Kit/Kit.swift'))).toBe(true);
  });

  const blob = (root: string, text: string) => git(root, ['hash-object', '-w', '--stdin'], text);
  const refusedAndRemoved = (root: string, result: ReturnType<typeof run>, named: string) => {
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(named);
    expect(existsSync(path.join(root, 'native-dist/ios'))).toBe(false);
  };

  it.each([true, false])('B06: refuses a tracked link by name (checked out as a link: %s)', (asLink) => {
    const root = tree();
    const rel = `${KIT}/Sources/Kit/Linked.swift`;
    if (asLink) symlinkSync('Kit.swift', path.join(root, rel));
    else write(path.join(root, rel), 'Kit.swift'); // what core.symlinks=false checks out
    git(root, ['update-index', '--add', '--cacheinfo', `120000,${blob(root, 'Kit.swift')},${rel}`]);

    refusedAndRemoved(root, fullRun(root), `${rel} is a symbolic link`);
  });

  it('B06: refuses a submodule in the kit by name', () => {
    const root = tree();
    const rel = `${KIT}/Sources/Module`;
    mkdirSync(path.join(root, rel));
    git(root, ['update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},${rel}`]);

    refusedAndRemoved(root, fullRun(root), `${rel} is a submodule`);
  });

  it.each([`${KIT}/Sources/Kit`, KIT, 'native/ios'])('B06: refuses to copy through %s when it is a link', (folder) => {
    const root = tree();
    const elsewhere = files();
    rmSync(path.join(root, folder), { recursive: true });
    symlinkSync(path.join(elsewhere, folder), path.join(root, folder));

    refusedAndRemoved(root, fullRun(root), `${folder} is a symbolic link`);
  });

  it('B06: refuses rules.json when it is a link', () => {
    const root = tree();
    rmSync(path.join(root, 'native/ios/rules.json'));
    symlinkSync(write(path.join(tempDir('izzy-ds-build-native-rules-'), 'rules.json')), path.join(root, 'native/ios/rules.json'));

    refusedAndRemoved(root, fullRun(root), 'native/ios/rules.json');
  });

  it('B07: keeps a folder name that ends in a newline', () => {
    const root = files();
    write(path.join(root, KIT, 'Sources/odd\n/Odd.swift'));
    track(root);

    const result = fullRun(root);

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(shippedKit(root, 'Sources/odd\n/Odd.swift'), 'utf8')).toBe('test input\n');
  });

  it.each([
    ['swift fails', (_: string) => standIns({ build: 'fail' })],
    ['lipo fails', (_: string) => standIns({ build: 'ok', lipoExit: 1 })],
    ['a tracked kit file is missing', (root: string) => { rmSync(path.join(root, KIT, 'Sources/Kit/Kit.swift')); return standIns({ build: 'ok' }); }],
    ['the manifest script fails', (root: string) => { write(path.join(root, 'scripts/write-native-manifest.mjs'), 'process.exit(1); // test input\n'); return standIns({ build: 'ok' }); }],
  ])('B08: leaves no native-dist/ios when %s', (_, break_) => {
    const root = tree();
    staleIn(root);
    const kept = write(path.join(root, 'native-dist/android/keep.txt'));

    const result = run({ script: scriptIn(root), cwd: root, bin: break_(root) });

    expect(result.status).not.toBe(0);
    expect(existsSync(path.join(root, 'native-dist/ios'))).toBe(false);
    expect(existsSync(kept)).toBe(true);
  });

  /** A PATH holding only what the script runs, without `missing`. */
  function toolbox(missing: string): string {
    const bin = standIns({ build: 'ok' });
    for (const tool of ['git', 'rm', 'mkdir', 'cp', 'node']) {
      const real = tool === 'node' ? process.execPath : execFileSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim();
      symlinkSync(real, path.join(bin, tool));
    }
    rmSync(path.join(bin, missing));
    return bin;
  }

  it.each(['git', 'swift', 'lipo', 'node'])('B08: says %s is missing before it deletes anything', (tool) => {
    const root = tree();
    const stale = staleIn(root);

    const result = run({ script: scriptIn(root), cwd: root, path: toolbox(tool) });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${tool} is not on PATH`);
    expect(existsSync(stale)).toBe(true);
  });

  it('B08: does not ask for node with --no-manifest', () => {
    const root = tree();

    const result = run({ script: scriptIn(root), cwd: root, args: ['--no-manifest'], path: toolbox('node') });

    expect(result.status, result.stderr).toBe(0);
  });

  it.each([
    ['one slice only', 'arm64'],
    ['a third slice', 'x86_64 arm64 arm64e'],
    ['nothing lipo can read', null],
  ])('C09: fails, with no payload and no manifest, when lipo -create leaves %s', (_, archs) => {
    const root = tree();
    write(path.join(root, 'scripts/write-native-manifest.mjs'), "import { writeFileSync } from 'node:fs';\nwriteFileSync(new URL('../manifest-ran', import.meta.url), 'test input'); // test input\n");

    const result = fullRun(root, { bin: standIns({ build: 'ok', archs }) });

    refusedAndRemoved(root, result, 'arm64 and x86_64');
    expect(existsSync(path.join(root, 'manifest-ran'))).toBe(false);
  });

  it('C09: takes the two slices in either order', () => {
    const root = tree();

    const result = fullRun(root, { bin: standIns({ build: 'ok', archs: 'arm64 x86_64' }) });

    expect(result.status, result.stderr).toBe(0);
  });

  it('C08: exits with the status of the step that failed when the clean-up fails too', () => {
    const root = tree();
    const bin = standIns();
    // test inputs: swift leaves an output folder and fails; from then on rm cannot remove anything
    const stuck = path.join(bin, 'stuck');
    program(path.join(bin, 'swift'), `#!/bin/sh\nmkdir -p "${root}/native-dist/ios" && : > "${stuck}"\nexit ${SWIFT_STOP}\n`);
    program(path.join(bin, 'rm'), `#!/bin/sh\nif [ -e "${stuck}" ]; then echo "test input rm" >&2; exit 1; fi\nexec /bin/rm "$@"\n`);

    const result = run({ script: scriptIn(root), cwd: root, bin });

    expect(result.status, result.stderr).toBe(SWIFT_STOP);
    expect(result.stderr).toContain('could not remove');
    expect(existsSync(path.join(root, 'native-dist/ios'))).toBe(true);
  });

  const CHECKER = 'native/ios/IzzyDSSwiftCheck';
  it.each(['native', 'native/ios', CHECKER, `${CHECKER}/.build-arm64`, `${CHECKER}/.build-x86_64`, 'scripts/write-native-manifest.mjs'])(
    'C01, C02: refuses a link at %s before it deletes anything', (rel) => {
      const root = tree();
      const other = tree();
      if (rel.includes('.build-')) mkdirSync(path.join(other, rel));
      rmSync(path.join(root, rel), { recursive: true, force: true });
      symlinkSync(path.join(other, rel), path.join(root, rel));
      const stale = staleIn(root);

      const result = run({ script: scriptIn(root), cwd: root, bin: standIns({ build: 'ok' }) });

      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain(`/${rel} is a symbolic link`);
      expect(existsSync(stale)).toBe(true);
    });

  it.each(['native/ios/RULES.JSON', 'native/ios/izzydstestkit/Extra.swift'])('C05: stops on %s, which git can return for the rules or the kit', (rel) => {
    const root = tree();
    write(path.join(root, rel));
    git(root, ['update-index', '--add', '--cacheinfo', `100644,${blob(root, 'test input\n')},${rel}`]);

    // git then matches the two pathspecs without regard to case
    refusedAndRemoved(root, fullRun(root, { env: { GIT_ICASE_PATHSPECS: '1' } }), `${rel} is neither`);
  });

  it('C07: refuses to be sourced by a shell whose $0 is the script, and leaves it as it was', () => {
    const root = tree();
    const stale = staleIn(root);
    // bash -c 'source "$0"' <script>: bash 3.2 gives BASH_SOURCE[0] and $0 the same value
    const caller = 'source "$0"; echo "returned $?"; case $- in *e*|*u*) echo changed ;; *) echo unchanged ;; esac; shopt -qo pipefail && echo pipefail; true';

    const result = spawnSync('/bin/bash', ['-c', caller, 'scripts/build-native-ios.sh'], { cwd: root, encoding: 'utf8', env: { ...cleanEnv(), PATH: `${standIns()}:${process.env.PATH}` } });

    expect(result.stdout, result.stderr).toBe('returned 1\nunchanged\n');
    expect(result.stderr).toContain('do not source');
    expect(existsSync(stale)).toBe(true);
  });

  it('is executable', () => {
    expect(lstatSync(SCRIPT).mode & 0o111).not.toBe(0);
  });
});
