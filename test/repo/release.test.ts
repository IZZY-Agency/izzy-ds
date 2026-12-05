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
import { tempDir } from '../helpers/temp.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');
const pkg = JSON.parse(read('package.json')) as { version: string; files: string[] };
const WORKFLOW_DIR = '.github/workflows';
const RELEASE = '.github/workflows/release.yml';
const releaseRaw = existsSync(path.join(ROOT, RELEASE)) ? read(RELEASE) : '';
const release = (parse(releaseRaw) ?? {}) as { on?: any; permissions?: unknown; jobs?: Record<string, any> };
const jobs = release.jobs ?? {};
const steps = (job: string): any[] => jobs[job]?.steps ?? [];
const actionOf = (step: any) => String(step.uses ?? '').split('@')[0];
const MANIFEST_SCRIPT = 'scripts/write-native-manifest.mjs';
const VERSION_SCRIPT = 'scripts/check-release-version.mjs';
const UNPACK = 'for f in native-staging/native-*.tar; do [ -e "$f" ] || continue; tar -xf "$f"; done';

/** A temp repository: a copy of each `rel` from this one (scripts, manifests), at the same relative path. */
function scratchRepo(rels: string[]): string {
  const dir = tempDir('izzy-release-');
  for (const rel of rels) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    copyFileSync(path.join(ROOT, rel), path.join(dir, rel));
  }
  return dir;
}

/** Runs `script` (a path inside `repo`) with Node from `cwd` (default: a folder outside the repository). */
function runScript(repo: string, script: string, args: string[] = [], cwd: string = tempDir('izzy-release-cwd-')) {
  const r = spawnSync(process.execPath, [path.join(repo, script), ...args], { cwd, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const write = (dir: string, rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
};

describe('release.yml', () => {
  it('runs only on a pushed v* tag, with no permission at the top level', () => {
    expect(release.on).toEqual({ push: { tags: ['v*'] } });
    expect(release.permissions).toEqual({});
  });

  it('gives id-token: write to the publish job only, through the npm-release environment, after a protected-ref check', () => {
    expect(Object.keys(jobs)).toEqual(expect.arrayContaining(['verify', 'publish']));
    for (const [id, job] of Object.entries(jobs)) {
      if (id === 'publish') expect(job.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
      else expect(JSON.stringify(job), id).not.toContain('id-token');
    }
    expect(jobs.publish.environment).toBe('npm-release');
    expect(String(jobs.verify.if)).toContain('github.ref_protected');
    expect(String(jobs.verify.if)).toContain("github.ref_type == 'tag'");
    expect(jobs.verify.permissions).toEqual({ contents: 'read' });
    expect(jobs.publish.needs).toContain('verify');
  });

  it('pins every action by SHA, never persists checkout credentials, bounds every job and caches nothing', () => {
    expect(Object.keys(jobs).length).toBeGreaterThan(0);
    for (const [id, job] of Object.entries(jobs)) {
      expect(typeof job['timeout-minutes'], id).toBe('number');
      for (const step of job.steps ?? []) {
        if (step.uses !== undefined) expect(step.uses, id).toMatch(/^[^@\s]+@[0-9a-f]{40}$/);
        if (actionOf(step) === 'actions/checkout') expect(step.with?.['persist-credentials'], id).toBe(false);
        expect(step.with?.cache, id).toBeUndefined();
        if (actionOf(step) === 'actions/setup-node') expect(step.with?.['package-manager-cache'], id).toBe(false);
      }
    }
  });

  it('verifies the tag, the types and the suite, building before the tests (the stylelint tests load dist/)', () => {
    expect(steps('verify').map((s) => s.run ?? actionOf(s))).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'npm ci',
      'node scripts/check-release-version.mjs "$GITHUB_REF_NAME"',
      'npm run typecheck',
      'npm run build',
      'npm test',
    ]);
  });

  it('publishes in the fixed order: build, download and unpack the native tars, write and check the manifest, publish', () => {
    const publish = steps('publish');
    expect(publish.map((s) => s.run ?? actionOf(s))).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'npm ci',
      'npm run build',
      'actions/download-artifact',
      UNPACK,
      `node ${MANIFEST_SCRIPT}`,
      `node ${MANIFEST_SCRIPT} --check`,
      'npm publish',
    ]);
    expect(publish[1].with?.['registry-url']).toBe('https://registry.npmjs.org');
    expect(publish[4].with).toEqual({ pattern: 'native-*.tar', 'merge-multiple': true, path: 'native-staging' });
  });

  it('holds every other job to the native-job contract (none in 0.1)', () => {
    for (const [id, job] of Object.entries(jobs)) {
      if (id === 'verify' || id === 'publish') continue;
      const platform = /^native-([a-z0-9-]+)$/.exec(id)?.[1];
      expect(platform, id).toBeDefined();
      expect(jobs.publish.needs, id).toContain(id);
      expect(job.permissions, id).toEqual({ contents: 'read' });
      expect(job.environment, id).toBeUndefined();
      const text = JSON.stringify(job.steps ?? []);
      expect(text, id).not.toContain('npm publish');
      expect(text, id).not.toContain('write-native-manifest');
      const uploads = (job.steps ?? []).filter((s: any) => actionOf(s) === 'actions/upload-artifact');
      expect(uploads.length, id).toBe(1);
      expect(uploads[0].with?.path, id).toBe(`native-${platform}.tar`);
      expect(uploads[0].with?.archive, id).toBe(false);
    }
  });

  it.skipIf(process.platform === 'win32')('unpacks a native tar with its executable bit, and passes with no tar at all', () => {
    // test input: one native file, executable, packed the way a native job packs it
    const src = tempDir('izzy-release-tar-src-');
    write(src, 'native-dist/ios/tool', '#!/bin/sh\necho test input\n');
    chmodSync(path.join(src, 'native-dist/ios/tool'), 0o755);
    const work = tempDir('izzy-release-tar-');
    mkdirSync(path.join(work, 'native-staging'));
    execFileSync('tar', ['-cf', path.join(work, 'native-staging/native-ios.tar'), 'native-dist/ios'], { cwd: src });
    const loop = steps('publish').find((s) => typeof s.run === 'string' && s.run.includes('tar -xf'))?.run;
    expect(loop).toBe(UNPACK);
    // GitHub's default shell for `run` on Linux: bash -e
    execFileSync('bash', ['-e', '-c', loop], { cwd: work });
    expect(statSync(path.join(work, 'native-dist/ios/tool')).mode & 0o111).toBe(0o111);
    const empty = tempDir('izzy-release-notar-');
    expect(spawnSync('bash', ['-e', '-c', loop], { cwd: empty }).status).toBe(0);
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

  it('says first that izzy-ds is not published yet', () => {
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

  it('states the requirements, Bun included', () => {
    expect(install).toContain('### Requirements');
    expect(install).toContain("Bun isn't supported in 0.1");
    expect(install).toContain('Node ≥ 22.20');
  });
});
