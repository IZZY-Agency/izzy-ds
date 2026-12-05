// The Claude Code plugin marketplace and the plugin folder (Plan 3 Task 19, spec §12). Everything read from this
// repository is real; every temp folder and the files in it are test inputs.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import spawn from 'cross-spawn';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { tempDir } from '../helpers/temp.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PLUGIN = path.join(ROOT, 'plugins/izzy-ds');
const SOURCE = 'skills/izzy-ds';
const COPY = 'plugins/izzy-ds/skills/izzy-ds';
const LICENSE_COPY = 'plugins/izzy-ds/LICENSE';
const SKILL = path.join(ROOT, SOURCE);
const SCRIPT = path.join(ROOT, 'scripts/sync-plugin-skill.mjs');
const SYNC = 'npm run sync:plugin-skill';

const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');
const json = (rel: string) => JSON.parse(read(rel)) as Record<string, unknown>;
const pkg = json('package.json') as { name: string; version: string; scripts: Record<string, string> };

/** Every entry under `dir` that isn't a folder, as sorted POSIX paths; a link is listed as itself, never followed. */
function entries(dir: string, rel = ''): { rel: string; link: boolean; file: boolean; exec: number }[] {
  const out: { rel: string; link: boolean; file: boolean; exec: number }[] = [];
  for (const name of readdirSync(path.join(dir, rel)).sort()) {
    const childRel = rel === '' ? name : `${rel}/${name}`;
    const stat = lstatSync(path.join(dir, childRel));
    if (stat.isDirectory()) out.push(...entries(dir, childRel));
    else out.push({ rel: childRel, link: stat.isSymbolicLink(), file: stat.isFile(), exec: stat.mode & 0o111 });
  }
  return out;
}

/** The first link at `rel` under `repo` or on the way to it, never followed; undefined when there is none. */
function linkOnTheWay(repo: string, rel: string): string | undefined {
  const parts = rel.split('/');
  return parts.map((_, i) => parts.slice(0, i + 1).join('/')).find((part) => lstatSync(path.join(repo, part), { throwIfNoEntry: false })?.isSymbolicLink());
}

/**
 * What first differs between the skill under `repo` and its copy there, naming the path and the command that fixes it;
 * null when equal. Executable bits are compared as the sync script compares them. No link is followed: one at or above
 * either folder, or inside one, is a difference of its own.
 */
function firstDifference(repo: string): string | null {
  for (const rel of [SOURCE, COPY]) {
    const link = linkOnTheWay(repo, rel);
    if (link !== undefined) return `${link} is a symlink; the skill and its copy are real folders`;
  }
  const source = path.join(repo, SOURCE);
  const copy = path.join(repo, COPY);
  const a = entries(source);
  const b = existsSync(copy) ? entries(copy) : [];
  const names = [...new Set([...a, ...b].map((e) => e.rel))].sort();
  for (const rel of names) {
    const from = a.find((e) => e.rel === rel);
    const to = b.find((e) => e.rel === rel);
    let what: string | null = null;
    if (from === undefined) what = 'is only in the plugin copy';
    else if (to === undefined) what = 'is missing from the plugin copy';
    else if (!from.file || !to.file) what = 'is not a regular file on both sides';
    else if (from.exec !== to.exec) what = 'has another executable bit';
    else if (!readFileSync(path.join(source, rel)).equals(readFileSync(path.join(copy, rel)))) what = 'has other bytes';
    if (what !== null) return `${rel} ${what}; run \`${SYNC}\``;
  }
  return null;
}

/** A temp folder holding `files` (test inputs). */
function folder(files: Record<string, string>): string {
  const dir = tempDir('izzy-ds-plugin-');
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

describe('the marketplace and plugin manifests', () => {
  it('lists the one plugin by a relative source with no version, and allows impeccable', () => {
    expect(json('.claude-plugin/marketplace.json')).toStrictEqual({
      name: 'izzy-ds',
      description: 'izzy-ds: make your own design system enforceable for AI coding agents',
      owner: { name: 'IZZY Agency' },
      allowCrossMarketplaceDependenciesOn: ['impeccable'],
      plugins: [{ name: 'izzy-ds', source: './plugins/izzy-ds', description: 'The izzy-ds skill' }],
    });
    expect(readdirSync(path.join(ROOT, '.claude-plugin'))).toEqual(['marketplace.json']);
  });

  it('names the plugin, the package version, the licence and impeccable with no version', () => {
    const manifest = json('plugins/izzy-ds/.claude-plugin/plugin.json');
    expect(manifest).toMatchObject({
      name: 'izzy-ds',
      version: pkg.version,
      author: { name: 'IZZY Agency' },
      license: 'MIT AND CC-BY-4.0',
      repository: 'https://github.com/IZZY-Agency/izzy-ds',
    });
    expect(manifest['description']).toBe('The izzy-ds skill');
    expect(manifest['dependencies']).toStrictEqual([{ name: 'impeccable', marketplace: 'impeccable' }]);
    expect(Object.keys(manifest).sort()).toEqual(['author', 'dependencies', 'description', 'license', 'name', 'repository', 'version']);
  });

  // No hook for now (review 1 of PR #64, P01 and P02): a per-edit hook would run a file the project controls before any
  // trust check, and fail on every edit where `node` isn't on PATH, while `izzy-ds hook` checks nothing yet. It comes
  // back with Plan 3 Task 21, once the owner has ruled on its trust model.
  it('ships no hook: no hooks folder or file, and nothing declares one', () => {
    expect(existsSync(path.join(PLUGIN, 'hooks'))).toBe(false);
    expect(entries(PLUGIN).map((e) => e.rel).filter((rel) => /(^|\/)hooks(\/|\.json$|$)/i.test(rel))).toEqual([]);
    expect(json('plugins/izzy-ds/.claude-plugin/plugin.json')).not.toHaveProperty('hooks');
    expect((json('.claude-plugin/marketplace.json')['plugins'] as unknown[])[0]).not.toHaveProperty('hooks');
    // a skill can declare hooks in its frontmatter too
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(read(`${COPY}/SKILL.md`))![1]!;
    expect(parse(frontmatter)).not.toHaveProperty('hooks');
  });
});

describe('the plugin folder', () => {
  it('holds only the manifest, the licence and the skill copy, with no link', () => {
    expect(readdirSync(path.join(ROOT, 'plugins'))).toEqual(['izzy-ds']);
    const all = entries(PLUGIN);
    expect(all.filter((e) => e.link || !e.file).map((e) => e.rel)).toEqual([]);
    expect(all.map((e) => e.rel).filter((rel) => !rel.startsWith('skills/izzy-ds/'))).toEqual(['.claude-plugin/plugin.json', 'LICENSE']);
    expect(existsSync(path.join(PLUGIN, 'CLAUDE.md'))).toBe(false);
  });

  // the folder is installed on its own: MIT asks for its notice in every copy. CC BY 4.0, for unslop.md alone, takes a
  // link to the licence text, which unslop.md carries with the author, the source and the changes.
  it('carries the licence texts its license field names', () => {
    expect(readFileSync(path.join(ROOT, LICENSE_COPY)).equals(readFileSync(path.join(ROOT, 'LICENSE'))), `run \`${SYNC}\``).toBe(true);
    expect(read(LICENSE_COPY)).toMatch(/^MIT License\n[\s\S]*Copyright \(c\) \d{4} IZZY Agency/);
    const unslop = read(`${COPY}/unslop.md`);
    for (const part of ['Damir Sokolovsky', 'https://github.com/heydamir/unslop', 'https://creativecommons.org/licenses/by/4.0/', 'Changes:']) expect(unslop).toContain(part);
  });

  it('has a copy of the skill equal in every name, byte and executable bit', () => {
    expect(entries(SKILL).map((e) => e.rel)).toContain('SKILL.md');
    expect(firstDifference(ROOT)).toBeNull();
  });

  /** A temp repo holding the skill files `files` and an equal copy of them (test inputs). */
  const twins = (files: Record<string, string>) =>
    folder(Object.fromEntries([SOURCE, COPY].flatMap((root) => Object.entries(files).map(([rel, text]) => [`${root}/${rel}`, text]))));
  const files = { 'SKILL.md': 'one\n', 'reference/a.md': 'two\n' };
  const tail = `; run \`${SYNC}\``;
  const differs = (change: (copy: string, source: string) => void) => {
    const repo = twins(files);
    expect(firstDifference(repo)).toBeNull();
    change(path.join(repo, COPY), path.join(repo, SOURCE));
    return firstDifference(repo);
  };

  it.skipIf(process.platform === 'win32')('would report each kind of difference, with the path and the command', () => {
    expect(differs((c) => writeFileSync(path.join(c, 'SKILL.md'), 'other\n'))).toBe(`SKILL.md has other bytes${tail}`);
    expect(differs((c) => rmSync(path.join(c, 'reference/a.md')))).toBe(`reference/a.md is missing from the plugin copy${tail}`);
    expect(differs((c) => writeFileSync(path.join(c, 'extra.md'), ''))).toBe(`extra.md is only in the plugin copy${tail}`);
    expect(differs((c) => chmodSync(path.join(c, 'SKILL.md'), 0o755))).toBe(`SKILL.md has another executable bit${tail}`);
    expect(differs((c) => renameSync(path.join(c, 'reference/a.md'), path.join(c, 'reference/A.md')))).toBe(`reference/A.md is only in the plugin copy${tail}`);
    expect(
      differs((c, source) => {
        rmSync(path.join(c, 'SKILL.md'));
        symlinkSync(path.join(source, 'SKILL.md'), path.join(c, 'SKILL.md'));
      }),
    ).toBe(`SKILL.md is not a regular file on both sides${tail}`);
  });

  it.skipIf(process.platform === 'win32')('would report executable bits that differ while both files stay executable', () => {
    expect(
      differs((c, source) => {
        chmodSync(path.join(source, 'SKILL.md'), 0o755);
        chmodSync(path.join(c, 'SKILL.md'), 0o744);
      }),
    ).toBe(`SKILL.md has another executable bit${tail}`);
  });

  it.skipIf(process.platform === 'win32')('would report a link at or above the skill or its copy, whatever it points at', () => {
    for (const link of ['skills', SOURCE, 'plugins/izzy-ds', COPY]) {
      const repo = twins(files);
      const moved = path.join(tempDir('izzy-ds-plugin-'), 'moved');
      renameSync(path.join(repo, link), moved);
      symlinkSync(moved, path.join(repo, link));
      expect(firstDifference(repo), link).toBe(`${link} is a symlink; the skill and its copy are real folders`);
    }
  });

  it('holds nothing of examples/', () => {
    const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
    const tracked = execFileSync('git', ['ls-files', '-z', 'examples'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
    expect(tracked.length).toBeGreaterThan(0);
    // an example that has run init holds its own copy of the skill: that file is the skill, not the example's
    const skill = new Set(entries(SKILL).map((e) => sha(path.join(SKILL, e.rel))));
    const examples = new Set(tracked.filter((f) => existsSync(path.join(ROOT, f)) && lstatSync(path.join(ROOT, f)).isFile()).map((f) => sha(path.join(ROOT, f))));
    const shared = entries(path.join(ROOT, 'plugins')).filter((e) => {
      const digest = sha(path.join(ROOT, 'plugins', e.rel));
      return examples.has(digest) && !skill.has(digest);
    });
    expect(shared.map((e) => e.rel)).toEqual([]);
  });

  it('stays out of the npm package, as the marketplace file does', () => {
    const run = spawn.sync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, npm_config_update_notifier: 'false' },
    });
    expect(run.status, run.stderr).toBe(0);
    const [packed] = JSON.parse(run.stdout) as [{ files: { path: string }[] }];
    const files = packed.files.map((f) => f.path);
    expect(files).toContain('skills/izzy-ds/SKILL.md');
    expect(files.filter((f) => f.startsWith('plugins/') || f.startsWith('.claude-plugin/') || f.startsWith('scripts/'))).toEqual([]);
  }, 60_000);
});

describe('skill discovery', () => {
  it('has one skill name: skills/izzy-ds, and its copy in the plugin', () => {
    const listed = execFileSync('git', ['ls-files', '-z', '--cached'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
    const skills = listed.filter((f) => path.posix.basename(f) === 'SKILL.md' && !f.startsWith('examples/'));
    expect(skills).toEqual(['plugins/izzy-ds/skills/izzy-ds/SKILL.md', 'skills/izzy-ds/SKILL.md']);
    expect(existsSync(path.join(ROOT, 'SKILL.md'))).toBe(false);
    for (const f of skills) expect(/^---\n(?:.*\n)*?name: izzy-ds\n/.test(read(f)), f).toBe(true);
    // where the skills CLI looks from the root (vercel-labs/skills docs/creating-skills.md)
    const found = ['skills', '.claude/skills', '.agents/skills'].flatMap((dir) =>
      existsSync(path.join(ROOT, dir)) ? entries(path.join(ROOT, dir)).filter((e) => path.posix.basename(e.rel) === 'SKILL.md').map((e) => `${dir}/${e.rel}`) : [],
    );
    expect(found).toEqual(['skills/izzy-ds/SKILL.md']);
  });
});

describe('scripts/sync-plugin-skill.mjs', () => {
  const sync = (repo: string, ...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo, encoding: 'utf8' });
  const copyOf = (repo: string) => firstDifference(repo);
  const listing = (dir: string) => entries(dir).map((e) => `${e.rel} ${e.link ? 'link' : readFileSync(path.join(dir, e.rel), 'utf8')}`);
  const source = { LICENSE: 'licence\n', 'skills/izzy-ds/SKILL.md': 'skill\n', 'skills/izzy-ds/reference/new.md': 'new\n' };

  it('has its package script', () => {
    expect(pkg.scripts['sync:plugin-skill']).toBe('node scripts/sync-plugin-skill.mjs');
  });

  it('copies a new file, rewrites a changed one and removes a stale one, and nothing else', () => {
    const repo = folder({
      ...source,
      [`${COPY}/SKILL.md`]: 'old\n',
      [`${COPY}/gone/stale.md`]: 'stale\n',
      'plugins/izzy-ds/.claude-plugin/plugin.json': '{}\n',
      [LICENSE_COPY]: 'old licence\n',
    });
    const run = sync(repo);
    expect(run.status, run.stderr).toBe(0);
    expect(copyOf(repo)).toBeNull();
    expect(existsSync(path.join(repo, COPY, 'gone'))).toBe(false);
    expect(readFileSync(path.join(repo, 'plugins/izzy-ds/.claude-plugin/plugin.json'), 'utf8')).toBe('{}\n');
    expect(readFileSync(path.join(repo, LICENSE_COPY), 'utf8')).toBe('licence\n');
    expect(run.stdout.split('\n').filter(Boolean)).toEqual([`removed ${COPY}/gone/stale.md`, `wrote ${COPY}/SKILL.md`, `wrote ${COPY}/reference/new.md`, `wrote ${LICENSE_COPY}`]);
    const again = sync(repo);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toBe(`${COPY} already matches skills/izzy-ds\n`);
  });

  it('creates the copy when there is none', () => {
    const repo = folder(source);
    expect(sync(repo).status).toBe(0);
    expect(copyOf(repo)).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('writes a new file over an old one: a hard link elsewhere keeps its bytes and mode', () => {
    const repo = folder({ ...source, [`${COPY}/SKILL.md`]: 'old\n', [`${COPY}/reference/new.md`]: 'new\n', [LICENSE_COPY]: 'old licence\n' });
    const outside = tempDir('izzy-ds-plugin-');
    chmodSync(path.join(repo, 'skills/izzy-ds/reference/new.md'), 0o755); // reference/new.md differs in its mode only
    const linked = [`${COPY}/SKILL.md`, `${COPY}/reference/new.md`, LICENSE_COPY].map((rel, i) => {
      const file = path.join(repo, rel);
      const other = path.join(outside, String(i));
      chmodSync(file, 0o640);
      linkSync(file, other);
      return { file, other, text: readFileSync(file, 'utf8') };
    });
    const run = sync(repo);
    expect(run.status, run.stderr).toBe(0);
    expect(copyOf(repo)).toBeNull();
    for (const { file, other, text } of linked) {
      expect(readFileSync(other, 'utf8'), other).toBe(text);
      expect(lstatSync(other).mode & 0o777, other).toBe(0o640);
      expect(lstatSync(file).ino, file).not.toBe(lstatSync(other).ino);
    }
  });

  it.skipIf(process.platform === 'win32')('replaces a link where the licence goes, and refuses a folder there or a linked licence', () => {
    const outside = folder({ 'target.md': 'keep\n' });
    const repo = folder(source);
    mkdirSync(path.join(repo, 'plugins/izzy-ds'), { recursive: true });
    symlinkSync(path.join(outside, 'target.md'), path.join(repo, LICENSE_COPY));
    const run = sync(repo);
    expect(run.status, run.stderr).toBe(0);
    expect(lstatSync(path.join(repo, LICENSE_COPY)).isFile()).toBe(true);
    expect(readFileSync(path.join(repo, LICENSE_COPY), 'utf8')).toBe('licence\n');
    expect(listing(outside)).toEqual(['target.md keep\n']);

    const withFolder = folder({ ...source, [`${LICENSE_COPY}/inside.md`]: 'x\n' });
    const refused = sync(withFolder);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(`${LICENSE_COPY} is a folder`);
    expect(existsSync(path.join(withFolder, COPY))).toBe(false);

    const linked = folder(source);
    rmSync(path.join(linked, 'LICENSE'));
    symlinkSync(path.join(outside, 'target.md'), path.join(linked, 'LICENSE'));
    const noLicence = sync(linked);
    expect(noLicence.status).toBe(1);
    expect(noLicence.stderr).toContain('LICENSE is a symlink');
    expect(existsSync(path.join(linked, COPY))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('exits 1 when the skill or a folder above it is a link, writing nothing', () => {
    for (const link of ['skills', 'skills/izzy-ds']) {
      const repo = folder(source);
      const moved = path.join(tempDir('izzy-ds-plugin-'), 'moved');
      renameSync(path.join(repo, link), moved);
      symlinkSync(moved, path.join(repo, link));
      const run = sync(repo);
      expect(run.status, link).toBe(1);
      expect(run.stderr).toContain(`${link} is a symlink`);
      expect(existsSync(path.join(repo, 'plugins'))).toBe(false);
    }
  });

  it('renames a file whose name changed only in letter case', () => {
    const repo = folder({ ...source, [`${COPY}/SKILL.md`]: 'skill\n', [`${COPY}/reference/NEW.md`]: 'new\n' });
    expect(sync(repo).status).toBe(0);
    expect(readdirSync(path.join(repo, COPY, 'reference'))).toEqual(['new.md']);
  });

  it('replaces a file where the skill has a folder, and the reverse', () => {
    const repo = folder({ ...source, [`${COPY}/reference`]: 'a file\n', [`${COPY}/SKILL.md/inside.md`]: 'x\n' });
    const run = sync(repo);
    expect(run.status, run.stderr).toBe(0);
    expect(copyOf(repo)).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('copies the executable bit, both ways', () => {
    const repo = folder({ ...source, [`${COPY}/SKILL.md`]: 'skill\n' });
    chmodSync(path.join(repo, 'skills/izzy-ds/reference/new.md'), 0o755);
    chmodSync(path.join(repo, COPY, 'SKILL.md'), 0o755);
    expect(sync(repo).status).toBe(0);
    expect(copyOf(repo)).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('exits 1 on a link in the skill, naming it, and writes nothing', () => {
    const repo = folder({ ...source, [`${COPY}/SKILL.md`]: 'old\n', [`${COPY}/stale.md`]: 'stale\n' });
    symlinkSync('../SKILL.md', path.join(repo, 'skills/izzy-ds/reference/link.md'));
    const before = listing(path.join(repo, COPY));
    const run = sync(repo);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('skills/izzy-ds/reference/link.md is a symlink');
    expect(listing(path.join(repo, COPY))).toEqual(before);
  });

  it.skipIf(process.platform === 'win32')('replaces a link in the copy without writing through it', () => {
    const outside = folder({ 'target.md': 'keep\n' });
    const repo = folder(source);
    mkdirSync(path.join(repo, COPY), { recursive: true });
    symlinkSync(path.join(outside, 'target.md'), path.join(repo, COPY, 'SKILL.md'));
    symlinkSync(outside, path.join(repo, COPY, 'reference'));
    const run = sync(repo);
    expect(run.status, run.stderr).toBe(0);
    expect(copyOf(repo)).toBeNull();
    expect(listing(outside)).toEqual(['target.md keep\n']);
  });

  it.skipIf(process.platform === 'win32')('exits 1 when a folder on the way to the copy is a link, writing nothing', () => {
    const outside = folder({ 'other.md': 'keep\n' });
    const repo = folder(source);
    mkdirSync(path.join(repo, 'plugins/izzy-ds/skills'), { recursive: true });
    symlinkSync(outside, path.join(repo, COPY));
    const run = sync(repo);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`${COPY} is a symlink`);
    expect(listing(outside)).toEqual(['other.md keep\n']);
  });

  it('exits 1 without the skill, leaving the copy, and takes no argument', () => {
    const repo = folder({ [`${COPY}/SKILL.md`]: 'copy\n' });
    const run = sync(repo);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('skills/izzy-ds');
    expect(readFileSync(path.join(repo, COPY, 'SKILL.md'), 'utf8')).toBe('copy\n');
    const full = folder(source);
    expect(sync(full, '--dry-run').status).toBe(1);
    expect(existsSync(path.join(full, COPY))).toBe(false);
  });
});

describe('the plugin job in ci.yml', () => {
  type Step = { uses?: string; run?: string; with?: Record<string, unknown> };
  const jobs = (parse(read('.github/workflows/ci.yml')) as { jobs: Record<string, { 'runs-on': string; 'timeout-minutes': number; steps: Step[] }> }).jobs;

  it('validates the marketplace and the plugin folder with the pinned Claude Code, strictly', () => {
    const job = jobs['plugin']!;
    expect(job['runs-on']).toBe('ubuntu-24.04');
    expect(job['timeout-minutes']).toBe(10);
    expect(job.steps.map((s) => s.uses?.split('@')[0]).filter(Boolean)).toEqual(['actions/checkout', 'actions/setup-node']);
    expect(job.steps[0]!.with).toEqual({ 'persist-credentials': false });
    const validate = 'npx --yes -p @anthropic-ai/claude-code@2.1.310 claude plugin validate';
    expect(job.steps.map((s) => s.run).filter(Boolean)).toEqual([`${validate} . --strict`, `${validate} plugins/izzy-ds --strict`]);
  });
});
