// The release workflow, the native manifest script, the release version check and the README's install lines (Plan 3
// Task 20, spec §9.6 and §12). Everything read from this repository is real; every temp folder and every file in it
// is a test input. The scripts run as child processes on temp copies, never on the real native-dist/.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { loadNativeManifest, parseNativeManifest, verifiedNativePath } from '../../src/core/native.js';
import { ACTION_PINS } from '../../src/lifecycle/ci/pins.js';
import { ROOT, runScript, scratchRepo, writeAt } from '../helpers/release-scratch.js';
import { tempDir } from '../helpers/temp.js';

const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');
const pkg = JSON.parse(read('package.json')) as { version: string; files: string[]; repository?: unknown };
const WORKFLOW_DIR = '.github/workflows';
const RELEASE = '.github/workflows/release.yml';
const releaseRaw = existsSync(path.join(ROOT, RELEASE)) ? read(RELEASE) : '';
const actionOf = (step: any) => String(step.uses ?? '').split('@')[0];
const MANIFEST_SCRIPT = 'scripts/write-native-manifest.mjs';
const VERSION_SCRIPT = 'scripts/check-release-version.mjs';

const write = writeAt;

/** Every way `text` (a release.yml) breaks the release contract (review 1 of PR #80, L01-L03, L15, L16); [] when none. */
function releaseProblems(text: string): string[] {
  const p: string[] = [];
  const wf = (parse(text) ?? {}) as Record<string, any>;
  const jobs = (wf.jobs ?? {}) as Record<string, any>;
  const eq = (what: string, got: unknown, want: unknown) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) p.push(`${what} is ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  };
  const sorted = (xs: unknown) => (Array.isArray(xs) ? [...xs].map(String).sort() : xs);
  const sig = (s: any) => (s.uses ? `uses ${actionOf(s)}` : `run ${String(s.run ?? '').trim().split('\n')[0]}`);
  eq('on', wf.on, { push: { tags: ['v*'] } });
  eq('the top-level permissions', wf.permissions, {});
  eq('concurrency', wf.concurrency, { group: 'release', 'cancel-in-progress': false, queue: 'max' });
  const natives = Object.keys(jobs).filter((id) => !['verify', 'pack', 'publish'].includes(id));
  for (const id of ['verify', 'pack', 'publish']) if (!(id in jobs)) p.push(`no ${id} job`);
  // nothing may skip a required check or let a job run past a failed or skipped one
  if (/\b(?:always|failure|cancelled|success)\s*\(/.test(text)) p.push('a status function in a condition');
  if (text.includes('continue-on-error')) p.push('continue-on-error');
  for (const [id, job] of Object.entries(jobs)) {
    if (id !== 'verify' && 'if' in job) p.push(`${id} has an if`);
    for (const s of job.steps ?? []) if ('if' in s) p.push(`a step of ${id} has an if`);
    if (typeof job['timeout-minutes'] !== 'number') p.push(`${id} has no numeric timeout-minutes`);
    if (id !== 'publish' && ('environment' in job || JSON.stringify(job).includes('id-token') || JSON.stringify(job).includes('npm publish')))
      p.push(`${id} has an environment, id-token or npm publish`);
    for (const s of job.steps ?? []) {
      if (s.uses && !/@[0-9a-f]{40}$/.test(s.uses)) p.push(`${id}: ${s.uses} is not pinned by SHA`);
      if (actionOf(s) === 'actions/checkout' && s.with?.['persist-credentials'] !== false) p.push(`${id}: a checkout persists credentials`);
      if (actionOf(s) === 'actions/setup-node' && s.with?.['package-manager-cache'] !== false) p.push(`${id}: setup-node may cache`);
      if (s.with && 'cache' in s.with) p.push(`${id}: a step caches`);
    }
  }
  eq('verify.if', jobs.verify?.if, "github.ref_type == 'tag' && github.ref_protected");
  eq('verify.permissions', jobs.verify?.permissions, { contents: 'read', actions: 'read' });
  eq('pack.permissions', jobs.pack?.permissions, { contents: 'read' });
  eq('publish.permissions', jobs.publish?.permissions, { contents: 'read', 'id-token': 'write' });
  eq('publish.environment', jobs.publish?.environment, 'npm-release');
  eq('pack.needs', sorted(jobs.pack?.needs), ['verify', ...natives].sort());
  eq('publish.needs', sorted(jobs.publish?.needs), ['pack', 'verify']);
  eq('verify steps', (jobs.verify?.steps ?? []).map(sig), [
    'uses actions/checkout',
    'uses actions/setup-node',
    'run node scripts/check-release-version.mjs "$GITHUB_REF_NAME"',
    'run git merge-base --is-ancestor "$GITHUB_SHA" origin/main',
    'run conclusion="$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?head_sha=$GITHUB_SHA&event=push&branch=main&per_page=1" --jq \'.workflow_runs[0].conclusion // "no run"\')"',
  ]);
  eq('verify checkout depth', jobs.verify?.steps?.[0]?.with?.['fetch-depth'], 0);
  if (!String(jobs.verify?.steps?.[4]?.run ?? '').includes('if [ "$conclusion" != success ]; then')) p.push('the CI check does not fail unless the run succeeded');
  eq('pack steps', (jobs.pack?.steps ?? []).map(sig), [
    'uses actions/checkout',
    'uses actions/setup-node',
    'run npm ci',
    'run npm run typecheck',
    'run npm run build',
    'run npm test',
    'uses actions/download-artifact',
    'run node scripts/unpack-native.mjs native-staging',
    'run node scripts/write-native-manifest.mjs',
    'run node scripts/write-native-manifest.mjs --check',
    'run mkdir "$RUNNER_TEMP/package" && npm pack --json --pack-destination "$RUNNER_TEMP/package" > "$RUNNER_TEMP/pack.json"',
    'run node scripts/check-packed.mjs "$RUNNER_TEMP/pack.json"',
    'run version="${GITHUB_REF_NAME#v}"',
    'run IZZY_DS_INSTALLED_PACKAGE="$RUNNER_TEMP/smoke/node_modules/izzy-ds" npx vitest run test/repo/installed-package.test.ts',
    'run name="izzy-ds-${GITHUB_REF_NAME#v}.tgz"',
    'uses actions/upload-artifact',
  ]);
  const smoke = String(jobs.pack?.steps?.[12]?.run ?? '');
  for (const part of ['npm install --prefix "$smoke" --ignore-scripts', '"$smoke/node_modules/.bin/izzy-ds" --version', 'if [ "$printed" != "$version" ]; then'])
    if (!smoke.includes(part)) p.push(`the smoke test lacks ${part}`);
  eq('the native download', jobs.pack?.steps?.[6]?.with, { pattern: 'native-*.tar', 'merge-multiple': true, path: 'native-staging' });
  eq('pack.outputs', jobs.pack?.outputs, { tarball: '${{ steps.tarball.outputs.name }}', sha256: '${{ steps.tarball.outputs.sha256 }}' });
  eq('the tarball upload', jobs.pack?.steps?.[15]?.with, { path: '${{ runner.temp }}/package/${{ steps.tarball.outputs.name }}', archive: false, 'if-no-files-found': 'error' });
  // publish runs no repository code: no checkout, no install, no build, no script
  eq('publish steps', (jobs.publish?.steps ?? []).map(sig), [
    'uses actions/setup-node',
    'uses actions/download-artifact',
    'run echo "$SHA256  $TARBALL" | sha256sum --check --strict',
    'run npm publish "$TARBALL" --ignore-scripts',
  ]);
  eq('publish setup-node', jobs.publish?.steps?.[0]?.with, { 'node-version': read('.nvmrc').trim(), 'registry-url': 'https://registry.npmjs.org', 'package-manager-cache': false });
  eq('publish download', jobs.publish?.steps?.[1]?.with, { name: '${{ needs.pack.outputs.tarball }}', path: '${{ runner.temp }}/package' });
  eq('publish sha check env', jobs.publish?.steps?.[2]?.env, { TARBALL: '${{ runner.temp }}/package/${{ needs.pack.outputs.tarball }}', SHA256: '${{ needs.pack.outputs.sha256 }}' });
  eq('publish env', jobs.publish?.steps?.[3]?.env, { TARBALL: '${{ runner.temp }}/package/${{ needs.pack.outputs.tarball }}' });
  // the native-job contract (Plans 5-6; none in 0.1)
  for (const id of natives) {
    const platform = /^native-([a-z][a-z0-9-]*)$/.exec(id)?.[1];
    if (platform === undefined) {
      p.push(`${id} is not a native-<platform> job`);
      continue;
    }
    const job = jobs[id];
    if (!(Array.isArray(job.needs) ? job.needs : [job.needs]).includes('verify')) p.push(`${id} does not need verify`);
    eq(`${id}.permissions`, job.permissions, { contents: 'read' });
    if (JSON.stringify(job).includes('write-native-manifest')) p.push(`${id} writes the native manifest`);
    if (!(job.steps ?? []).some((s: any) => String(s.run ?? '').includes(`tar --format=ustar -cf native-${platform}.tar native-dist/${platform}`)))
      p.push(`${id} does not make native-${platform}.tar with tar --format=ustar`);
    const uploads = (job.steps ?? []).filter((s: any) => actionOf(s) === 'actions/upload-artifact');
    eq(`${id} uploads`, uploads.map((s: any) => s.with), [{ path: `native-${platform}.tar`, archive: false, 'if-no-files-found': 'error' }]);
  }
  return p;
}

// A native job that meets the contract (test input for the mutants below; Plans 5-6 add the real ones).
const NATIVE_JOB = `  native-ios:
    needs: [verify]
    runs-on: macos-15
    timeout-minutes: 30
    permissions:
      contents: read
    steps:
      - uses: ${ACTION_PINS.checkout.uses} # v7.0.1
        with:
          persist-credentials: false
      - run: COPYFILE_DISABLE=1 tar --format=ustar -cf native-ios.tar native-dist/ios
      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          path: native-ios.tar
          archive: false
          if-no-files-found: error
`;
const withNative = (text: string, job: string = NATIVE_JOB) =>
  `${text.replace('  pack:\n    needs: [verify]\n', '  pack:\n    needs: [verify, native-ios]\n')}${job}`;

describe('release.yml', () => {
  it('meets the release contract', () => {
    expect(releaseProblems(releaseRaw)).toEqual([]);
  });

  it('accepts a native job that meets the contract, listed in pack.needs', () => {
    const text = withNative(releaseRaw);
    expect(text).toContain('needs: [verify, native-ios]');
    expect(releaseProblems(text)).toEqual([]);
  });

  // Each mutant is a release.yml the contract must refuse.
  const swap = (from: string, to: string) => (t: string) => {
    expect(t, from).toContain(from);
    return t.replace(from, to);
  };
  const mutants: [string, (t: string) => string][] = [
    ['the protection condition weakened', swap("github.ref_type == 'tag' && github.ref_protected", "github.ref_type == 'tag' || github.ref_protected")],
    ['the protection condition dropped', swap("    if: github.ref_type == 'tag' && github.ref_protected\n", '')],
    ['verify run always', swap("github.ref_type == 'tag' && github.ref_protected", "always() && github.ref_protected")],
    ['publish run whatever pack did', swap('  publish:\n    needs: [verify, pack]\n', "  publish:\n    if: ${{ !cancelled() }}\n    needs: [verify, pack]\n")],
    ['publish with a plain condition', swap('  publish:\n    needs: [verify, pack]\n', "  publish:\n    if: github.ref_type == 'tag'\n    needs: [verify, pack]\n")],
    ['a step condition in pack', swap('      - run: npm test\n', "      - if: github.event_name == 'push'\n        run: npm test\n")],
    ['continue-on-error on a check', swap('      - run: npm test\n', '      - run: npm test\n        continue-on-error: true\n')],
    ['publish not needing verify', swap('needs: [verify, pack]', 'needs: [pack]')],
    ['pack not needing verify', swap('  pack:\n    needs: [verify]\n', '  pack:\n    needs: []\n')],
    ['no exact-commit CI check', swap('&event=push&branch=main&per_page=1', '&per_page=1')],
    ['no main ancestry check', swap('      - name: the tagged commit is on main\n        run: git merge-base --is-ancestor "$GITHUB_SHA" origin/main\n', '')],
    ['a shallow verify checkout', swap('          fetch-depth: 0\n', '')],
    ['a checkout in publish', swap('    steps:\n      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0\n        with:\n          node-version: ', `    steps:\n      - uses: ${ACTION_PINS.checkout.uses} # v7.0.1\n        with:\n          persist-credentials: false\n      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0\n        with:\n          node-version: `)],
    ['an install in publish', swap('        run: npm publish "$TARBALL" --ignore-scripts', '        run: npm ci && npm publish "$TARBALL" --ignore-scripts')],
    ['publish without the sha256 check', swap('        run: echo "$SHA256  $TARBALL" | sha256sum --check --strict', '        run: echo "$SHA256"')],
    ['id-token in pack', swap('    permissions:\n      contents: read\n    outputs:', "    permissions:\n      contents: read\n      id-token: write\n    outputs:")],
    ['the pending queue dropped', swap('  queue: max\n', '')],
    ['no smoke test', swap('          npm install --prefix "$smoke" --ignore-scripts --no-audit --no-fund "$RUNNER_TEMP/package/izzy-ds-$version.tgz"\n', '')],
    ['no tests before packing', swap('      - run: npm test\n', '')],
    ['the unchecked tar loop back', swap('      - run: node scripts/unpack-native.mjs native-staging\n', '      - run: for f in native-staging/native-*.tar; do tar -xf "$f"; done\n')],
  ];
  const nativeMutants: [string, string][] = [
    ['a native job not needing verify', NATIVE_JOB.replace('    needs: [verify]\n', '    needs: []\n')],
    ['a native job whose missing artifact passes', NATIVE_JOB.replace('if-no-files-found: error', 'if-no-files-found: warn')],
    ['a native job packing with the default tar format', NATIVE_JOB.replace('tar --format=ustar -cf', 'tar -cf')],
    ['a native job writing the manifest', NATIVE_JOB.replace('      - run: COPYFILE_DISABLE', '      - run: node scripts/write-native-manifest.mjs\n      - run: COPYFILE_DISABLE')],
    ['a native job with id-token', NATIVE_JOB.replace('      contents: read\n', '      contents: read\n      id-token: write\n')],
  ];
  it.each(mutants)('refuses a release.yml with %s', (_name, mutate) => {
    const text = mutate(releaseRaw);
    expect(text).not.toBe(releaseRaw);
    expect(releaseProblems(text)).not.toEqual([]);
  });
  it.each(nativeMutants)('refuses %s', (_name, job) => {
    expect(job).not.toBe(NATIVE_JOB);
    expect(releaseProblems(withNative(releaseRaw, job))).not.toEqual([]);
  });
  it('refuses a native job left out of pack.needs', () => {
    expect(releaseProblems(`${releaseRaw}${NATIVE_JOB}`)).not.toEqual([]);
  });

  it('is the only workflow that can publish', () => {
    for (const f of readdirSync(path.join(ROOT, WORKFLOW_DIR)).filter((n) => /\.ya?ml$/.test(n) && n !== 'release.yml')) {
      const text = read(`${WORKFLOW_DIR}/${f}`);
      expect(text, f).not.toContain('id-token');
      expect(text, f).not.toContain('npm publish');
    }
  });

  it('pins checkout and setup-node to ACTION_PINS, here and in ci.yml', () => {
    for (const file of [RELEASE, `${WORKFLOW_DIR}/ci.yml`]) {
      const wf = parse(read(file)) as { jobs: Record<string, { steps?: any[] }> };
      const used = Object.values(wf.jobs).flatMap((j) => j.steps ?? []).map((s) => s.uses).filter(Boolean) as string[];
      const checkouts = used.filter((u) => u.startsWith('actions/checkout@'));
      const setups = used.filter((u) => u.startsWith('actions/setup-node@'));
      expect(checkouts.length, file).toBeGreaterThan(0);
      expect(setups.length, file).toBeGreaterThan(0);
      for (const u of checkouts) expect(u, file).toBe(ACTION_PINS.checkout.uses);
      for (const u of setups) expect(u, file).toBe(ACTION_PINS.setupNode.uses);
    }
  });
});

describe('write-native-manifest.mjs', () => {
  it('writes an empty manifest the kit reads when there is no native file yet (0.1)', async () => {
    const repo = scratchRepo([MANIFEST_SCRIPT, 'package.json']);
    const r = runScript(repo, MANIFEST_SCRIPT);
    expect(r.status, r.out).toBe(0);
    expect(JSON.parse(readFileSync(path.join(repo, 'native-dist/manifest.json'), 'utf8'))).toEqual({ version: 1, files: {} });
    expect(await loadNativeManifest(repo)).toEqual({ version: 1, files: {} });
    expect(runScript(repo, MANIFEST_SCRIPT, ['--check']).status).toBe(0);
  });

  it("writes each file's sha256, keys sorted, in the form the kit's reader verifies, and --check names a changed file", async () => {
    const repo = scratchRepo([MANIFEST_SCRIPT, 'package.json']);
    // test inputs: two native files
    write(repo, 'native-dist/ios/tool', 'test input: ios tool\n');
    write(repo, 'native-dist/android/lib.jar', 'test input: android jar\n');
    const r = runScript(repo, MANIFEST_SCRIPT);
    expect(r.status, r.out).toBe(0);
    const text = readFileSync(path.join(repo, 'native-dist/manifest.json'), 'utf8');
    const manifest = parseNativeManifest(text);
    expect(Object.keys(manifest.files)).toEqual(['native-dist/android/lib.jar', 'native-dist/ios/tool']);
    expect(manifest.files['native-dist/ios/tool']).toBe(
      `sha256:${createHash('sha256').update('test input: ios tool\n').digest('hex')}`,
    );
    expect(realpathSync(await verifiedNativePath('native-dist/ios/tool', repo))).toBe(realpathSync(path.join(repo, 'native-dist/ios/tool')));
    expect(realpathSync(await verifiedNativePath('native-dist/android/lib.jar', repo))).toBe(realpathSync(path.join(repo, 'native-dist/android/lib.jar')));
    expect(runScript(repo, MANIFEST_SCRIPT, ['--check']).status).toBe(0);

    write(repo, 'native-dist/ios/tool', 'test input: ios tool, changed\n');
    const check = runScript(repo, MANIFEST_SCRIPT, ['--check']);
    expect(check.status).toBe(1);
    expect(check.out).toContain('native-dist/ios/tool');
    expect(check.out).not.toContain('native-dist/android/lib.jar');
    expect(readFileSync(path.join(repo, 'native-dist/manifest.json'), 'utf8')).toBe(text); // --check writes nothing
  });

  it('--check names a file missing from the manifest and an entry whose file is gone', () => {
    const repo = scratchRepo([MANIFEST_SCRIPT, 'package.json']);
    write(repo, 'native-dist/ios/a', 'test input a\n');
    expect(runScript(repo, MANIFEST_SCRIPT).status).toBe(0);
    write(repo, 'native-dist/ios/b', 'test input b\n');
    let check = runScript(repo, MANIFEST_SCRIPT, ['--check']);
    expect(check.status).toBe(1);
    expect(check.out).toContain('native-dist/ios/b');
    expect(runScript(repo, MANIFEST_SCRIPT).status).toBe(0);
    rmSync(path.join(repo, 'native-dist/ios/a'));
    check = runScript(repo, MANIFEST_SCRIPT, ['--check']);
    expect(check.status).toBe(1);
    expect(check.out).toContain('native-dist/ios/a');
  });

  it('--check fails when there is no manifest', () => {
    const repo = scratchRepo([MANIFEST_SCRIPT, 'package.json']);
    const check = runScript(repo, MANIFEST_SCRIPT, ['--check']);
    expect(check.status).toBe(1);
    expect(check.out).toContain('native-dist/manifest.json');
  });

  it.skipIf(process.platform === 'win32')('refuses a symlink under native-dist, and a native-dist that is a symlink, writing nothing', () => {
    const repo = scratchRepo([MANIFEST_SCRIPT, 'package.json']);
    const outside = tempDir('izzy-release-outside-');
    write(outside, 'secret', 'test input outside the repository\n');
    mkdirSync(path.join(repo, 'native-dist'));
    symlinkSync(path.join(outside, 'secret'), path.join(repo, 'native-dist/link'));
    const r = runScript(repo, MANIFEST_SCRIPT);
    expect(r.status).toBe(1);
    expect(r.out).toContain('native-dist/link');
    expect(existsSync(path.join(repo, 'native-dist/manifest.json'))).toBe(false);

    const repo2 = scratchRepo([MANIFEST_SCRIPT, 'package.json']);
    symlinkSync(outside, path.join(repo2, 'native-dist'));
    expect(runScript(repo2, MANIFEST_SCRIPT).status).toBe(1);
    expect(existsSync(path.join(outside, 'manifest.json'))).toBe(false);
  });

  it('refuses an unknown argument', () => {
    const repo = scratchRepo([MANIFEST_SCRIPT, 'package.json']);
    expect(runScript(repo, MANIFEST_SCRIPT, ['--chek']).status).toBe(1);
    expect(existsSync(path.join(repo, 'native-dist/manifest.json'))).toBe(false);
  });

  it('ships the manifest without committing one: native-dist is ignored by git and listed in package.json files', () => {
    expect(execFileSync('git', ['ls-files', 'native-dist'], { cwd: ROOT, encoding: 'utf8' })).toBe('');
    expect(read('.gitignore').split('\n')).toContain('/native-dist');
    expect(pkg.files).toContain('native-dist');
  });
});

describe('check-release-version.mjs', () => {
  const RELEASE_FILES = [VERSION_SCRIPT, 'package.json', 'compat.json', 'plugins/izzy-ds/.claude-plugin/plugin.json', 'README.md'];
  /** The four places that carry the version, as the release checklist bumps them; `keep` leaves one at `from`. */
  const CARRIERS = ['package.json', 'compat.json', 'plugins/izzy-ds/.claude-plugin/plugin.json', 'README.md'] as const;
  function bump(repo: string, from: string, to: string, keep?: (typeof CARRIERS)[number]): void {
    const json = (rel: string, key: string) => {
      const file = path.join(repo, rel);
      const data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      expect(data[key], rel).toBe(from);
      writeFileSync(file, `${JSON.stringify({ ...data, [key]: to }, null, 2)}\n`);
    };
    if (keep !== 'package.json') json('package.json', 'version');
    if (keep !== 'compat.json') json('compat.json', 'izzyDs');
    if (keep !== 'plugins/izzy-ds/.claude-plugin/plugin.json') json('plugins/izzy-ds/.claude-plugin/plugin.json', 'version');
    if (keep !== 'README.md') {
      const file = path.join(repo, 'README.md');
      const text = readFileSync(file, 'utf8');
      const next = text.replaceAll(`izzy-ds@${from} init`, `izzy-ds@${to} init`).replaceAll(`IZZY-Agency/izzy-ds@v${from}`, `IZZY-Agency/izzy-ds@v${to}`);
      expect(next).not.toBe(text);
      writeFileSync(file, next);
    }
  }
  const installOf = (repo: string) => readFileSync(path.join(repo, 'README.md'), 'utf8');
  const setReadme = (repo: string, text: string) => writeFileSync(path.join(repo, 'README.md'), text); // test input

  it(`passes v<package.json version> on the current tree, from any folder, and refuses another tag`, () => {
    expect(runScript(ROOT, VERSION_SCRIPT, [`v${pkg.version}`]).status).toBe(0);
    expect(runScript(ROOT, VERSION_SCRIPT, [`v${pkg.version}`], ROOT).status).toBe(0);
    const other = runScript(ROOT, VERSION_SCRIPT, ['v9.9.9']);
    expect(other.status).toBe(1);
    expect(other.out).toContain('v9.9.9');
    for (const bad of [pkg.version, `refs/tags/v${pkg.version}`, `V${pkg.version}`]) expect(runScript(ROOT, VERSION_SCRIPT, [bad]).status, bad).toBe(1);
    expect(runScript(ROOT, VERSION_SCRIPT, []).status).toBe(1);
  });

  it('allows plain releases only: a prerelease, build metadata or a leading zero is refused, saying so', () => {
    for (const tag of [`v${pkg.version}-rc.1`, `v${pkg.version}+build.5`, `v${pkg.version}-rc.01`]) {
      const r = runScript(ROOT, VERSION_SCRIPT, [tag]);
      expect(r.status, tag).toBe(1);
      expect(r.out, tag).toContain('plain releases only');
    }
    for (const tag of ['v01.2.3', 'v1.02.3', 'v1.2.03', 'v1.2']) {
      const r = runScript(ROOT, VERSION_SCRIPT, [tag]);
      expect(r.status, tag).toBe(1);
      expect(r.out, tag).toContain('no leading zeros');
    }
    // the same policy for package.json's own version, every carrier bumped alike (test input)
    for (const [to, says] of [
      ['1.2.3-rc.1', 'plain releases only'],
      ['1.2.3+build.5', 'plain releases only'],
      ['01.2.3', 'no leading zeros'],
    ] as const) {
      const repo = scratchRepo(RELEASE_FILES);
      bump(repo, pkg.version, to);
      const r = runScript(repo, VERSION_SCRIPT, [`v${to}`]);
      expect(r.status, to).toBe(1);
      expect(r.out, to).toContain(says);
    }
  });

  it('passes on a copy with every carrier bumped to another version, and names each carrier left behind', () => {
    const repo = scratchRepo(RELEASE_FILES);
    bump(repo, pkg.version, '1.2.3'); // test input: a later release
    const ok = runScript(repo, VERSION_SCRIPT, ['v1.2.3']);
    expect(ok.out).toContain('matches');
    expect(ok.status).toBe(0);
    for (const keep of CARRIERS) {
      const left = scratchRepo(RELEASE_FILES);
      bump(left, pkg.version, '1.2.3', keep);
      const r = runScript(left, VERSION_SCRIPT, ['v1.2.3']);
      expect(r.status, keep).toBe(1);
      expect(r.out, keep).toContain(keep);
    }
  });

  it("refuses when compat.json's izzyDs or the plugin manifest names another version, or none", () => {
    for (const [rel, key] of [
      ['compat.json', 'izzyDs'],
      ['plugins/izzy-ds/.claude-plugin/plugin.json', 'version'],
    ] as const) {
      const repo = scratchRepo(RELEASE_FILES);
      expect(runScript(repo, VERSION_SCRIPT, [`v${pkg.version}`]).status).toBe(0);
      const file = path.join(repo, rel);
      const data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      writeFileSync(file, JSON.stringify({ ...data, [key]: '9.9.9' })); // test input
      let r = runScript(repo, VERSION_SCRIPT, [`v${pkg.version}`]);
      expect(r.status, rel).toBe(1);
      expect(r.out, rel).toContain(rel);
      const { [key]: _v, ...without } = data;
      writeFileSync(file, JSON.stringify(without)); // test input
      r = runScript(repo, VERSION_SCRIPT, [`v${pkg.version}`]);
      expect(r.status, rel).toBe(1);
      expect(r.out, rel).toContain(rel);
    }
  });

  it("reads README.md's Install section only, needs both complete commands there, and compares whole tokens", () => {
    const readme = read('README.md');
    const npm = `npx --prefix=/ izzy-ds@${pkg.version} init`;
    const market = `claude plugin marketplace add IZZY-Agency/izzy-ds@v${pkg.version}`;
    expect(readme).toContain(npm);
    expect(readme).toContain(market);
    const cases: [string, (t: string) => string][] = [
      ['the npm command moved out of the Install section', (t) => `${t.replace(npm, 'npx izzy-ds init')}\n## Elsewhere\n\n\`${npm}\`\n`],
      ['no marketplace command', (t) => t.replace(market, 'claude plugin marketplace add IZZY-Agency/izzy-ds')],
      ['a build suffix on the npm version', (t) => t.replace(npm, `npx --prefix=/ izzy-ds@${pkg.version}+build init`)],
      ['a build suffix on the marketplace ref', (t) => t.replace(market, `${market}+build`)],
      ['a longer version on the npm command', (t) => t.replace(npm, `npx --prefix=/ izzy-ds@${pkg.version}.1 init`)],
      ['another pinned version in the section', (t) => t.replace('### Requirements', `Or \`izzy-ds@9.9.9\`.\n\n### Requirements`)],
    ];
    for (const [name, edit] of cases) {
      const repo = scratchRepo(RELEASE_FILES);
      const changed = edit(installOf(repo));
      expect(changed, name).not.toBe(readme);
      setReadme(repo, changed);
      const r = runScript(repo, VERSION_SCRIPT, [`v${pkg.version}`]);
      expect(r.status, name).toBe(1);
      expect(r.out, name).toContain('README.md');
    }
    // the skill route tracks the repository on purpose, and a pin outside the Install section is not the check's
    const repo = scratchRepo(RELEASE_FILES);
    setReadme(repo, `${installOf(repo)}\n## Elsewhere\n\nOld: \`izzy-ds@9.9.9\`.\n`);
    expect(runScript(repo, VERSION_SCRIPT, [`v${pkg.version}`]).status).toBe(0);
  });
});

describe('README install section', () => {
  const readme = read('README.md');
  const install = /\n## Install\n([\s\S]*?)(?=\n## )/.exec(readme)?.[1] ?? '';

  // Only the unreleased 0.0.0 must say so; from the first release on, the test asks nothing about status (L17).
  it.runIf(pkg.version === '0.0.0')('says first that izzy-ds is not published yet, while package.json is 0.0.0', () => {
    expect(install).not.toBe('');
    const first = install.trim().split('\n')[0]!;
    expect(first).toMatch(/not published yet/);
    expect(first).toMatch(/first release/);
  });

  it('names the exact current version on every install line, never @latest', () => {
    expect(readme).toContain(`npx --prefix=/ izzy-ds@${pkg.version} init`);
    expect(install).toContain('npx skills add IZZY-Agency/izzy-ds --skill izzy-ds');
    expect(install).toContain('claude plugin marketplace add pbakaus/impeccable');
    expect(install).toContain(`claude plugin marketplace add IZZY-Agency/izzy-ds@v${pkg.version}`);
    expect(install).toContain('claude plugin install izzy-ds@izzy-ds');
    expect(readme).not.toContain('@latest');
  });

  it('claims a pinned version only for the npm command and the izzy-ds marketplace line', () => {
    expect(install).toContain('The `npx` command and the izzy-ds marketplace line below name the exact version they install.');
    expect(install).not.toMatch(/each names the exact version|every (install )?line names/);
  });

  it('states the requirements, Bun included', () => {
    expect(install).toContain('### Requirements');
    expect(install).toContain("Bun isn't supported in 0.1");
    expect(install).toContain('Node ≥ 22.20');
  });
});

describe('package.json for npm trusted publishing', () => {
  // npm compares repository.url with the publishing workflow's repository, exactly; this is npm's normalized form.
  it('names the GitHub repository in the form npm normalizes to', () => {
    expect(pkg.repository).toEqual({ type: 'git', url: 'git+https://github.com/IZZY-Agency/izzy-ds.git' });
  });
});
