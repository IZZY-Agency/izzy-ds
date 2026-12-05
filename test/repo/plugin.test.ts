// The Claude Code plugin marketplace and the plugin folder (Plan 3 Task 19, spec §12). Everything read from this
// repository is real; every temp project, skill file and broken CLI below is a test input.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import spawn from 'cross-spawn';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { isKitHookHandler, IZZY_HOOK_MARKER } from '../../src/lifecycle/plan/ownership.js';
import { pluginHooksJson } from '../../src/lifecycle/wire/hooks.js';
import { tempDir } from '../helpers/temp.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PLUGIN = path.join(ROOT, 'plugins/izzy-ds');
const SKILL = path.join(ROOT, 'skills/izzy-ds');
const SCRIPT = path.join(ROOT, 'scripts/sync-plugin-skill.mjs');
const GUARD = 'hooks/izzy-ds-hook.mjs';
const SYNC = 'npm run sync:plugin-skill';

const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');
const json = (rel: string) => JSON.parse(read(rel)) as Record<string, unknown>;
const pkg = json('package.json') as { name: string; version: string; scripts: Record<string, string> };

/** Every entry under `dir` that isn't a folder, as sorted POSIX paths; a link is listed as itself, never followed. */
function entries(dir: string, rel = ''): { rel: string; link: boolean; file: boolean; exec: boolean }[] {
  const out: { rel: string; link: boolean; file: boolean; exec: boolean }[] = [];
  for (const name of readdirSync(path.join(dir, rel)).sort()) {
    const childRel = rel === '' ? name : `${rel}/${name}`;
    const stat = lstatSync(path.join(dir, childRel));
    if (stat.isDirectory()) out.push(...entries(dir, childRel));
    else out.push({ rel: childRel, link: stat.isSymbolicLink(), file: stat.isFile(), exec: (stat.mode & 0o111) !== 0 });
  }
  return out;
}

/** What first differs between the skill and its copy, naming the path and the command that fixes it; null when equal. */
function firstDifference(source: string, copy: string): string | null {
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
      plugins: [{ name: 'izzy-ds', source: './plugins/izzy-ds', description: 'The izzy-ds skill and the Swift/Kotlin edit-tier hook' }],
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
    expect(manifest['description']).toEqual(expect.stringMatching(/\S/));
    expect(manifest['dependencies']).toStrictEqual([{ name: 'impeccable', marketplace: 'impeccable' }]);
    expect(Object.keys(manifest).sort()).toEqual(['author', 'dependencies', 'description', 'license', 'name', 'repository', 'version']);
  });

  it('has hooks.json exactly as pluginHooksJson() writes it', () => {
    expect(read('plugins/izzy-ds/hooks/hooks.json')).toBe(pluginHooksJson());
  });
});

describe('the plugin folder', () => {
  it('holds only the manifest, the hook and its guard, and the skill copy, with no link', () => {
    expect(readdirSync(path.join(ROOT, 'plugins'))).toEqual(['izzy-ds']);
    const all = entries(PLUGIN);
    expect(all.filter((e) => e.link || !e.file).map((e) => e.rel)).toEqual([]);
    expect(all.map((e) => e.rel).filter((rel) => !rel.startsWith('skills/izzy-ds/'))).toEqual(['.claude-plugin/plugin.json', 'hooks/hooks.json', GUARD]);
    expect(existsSync(path.join(PLUGIN, 'CLAUDE.md'))).toBe(false);
  });

  it('has a copy of the skill equal in every name, byte and executable bit', () => {
    expect(entries(SKILL).map((e) => e.rel)).toContain('SKILL.md');
    expect(firstDifference(SKILL, path.join(PLUGIN, 'skills/izzy-ds'))).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('would report each kind of difference, with the path and the command', () => {
    const files = { 'SKILL.md': 'one\n', 'reference/a.md': 'two\n' };
    const source = folder(files);
    const differs = (change: (copy: string) => void) => {
      const copy = folder(files);
      expect(firstDifference(source, copy)).toBeNull();
      change(copy);
      return firstDifference(source, copy);
    };
    const tail = `; run \`${SYNC}\``;
    expect(differs((c) => writeFileSync(path.join(c, 'SKILL.md'), 'other\n'))).toBe(`SKILL.md has other bytes${tail}`);
    expect(differs((c) => rmSync(path.join(c, 'reference/a.md')))).toBe(`reference/a.md is missing from the plugin copy${tail}`);
    expect(differs((c) => writeFileSync(path.join(c, 'extra.md'), ''))).toBe(`extra.md is only in the plugin copy${tail}`);
    expect(differs((c) => chmodSync(path.join(c, 'SKILL.md'), 0o755))).toBe(`SKILL.md has another executable bit${tail}`);
    expect(differs((c) => renameSync(path.join(c, 'reference/a.md'), path.join(c, 'reference/A.md')))).toBe(`reference/A.md is only in the plugin copy${tail}`);
    expect(
      differs((c) => {
        rmSync(path.join(c, 'SKILL.md'));
        symlinkSync(path.join(source, 'SKILL.md'), path.join(c, 'SKILL.md'));
      }),
    ).toBe(`SKILL.md is not a regular file on both sides${tail}`);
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
  const COPY = 'plugins/izzy-ds/skills/izzy-ds';
  const sync = (repo: string, ...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo, encoding: 'utf8' });
  const copyOf = (repo: string) => firstDifference(path.join(repo, 'skills/izzy-ds'), path.join(repo, COPY));
  const listing = (dir: string) => entries(dir).map((e) => `${e.rel} ${e.link ? 'link' : readFileSync(path.join(dir, e.rel), 'utf8')}`);
  const source = { 'skills/izzy-ds/SKILL.md': 'skill\n', 'skills/izzy-ds/reference/new.md': 'new\n' };

  it('has its package script', () => {
    expect(pkg.scripts['sync:plugin-skill']).toBe('node scripts/sync-plugin-skill.mjs');
  });

  it('copies a new file, rewrites a changed one and removes a stale one, and nothing else', () => {
    const repo = folder({
      ...source,
      [`${COPY}/SKILL.md`]: 'old\n',
      [`${COPY}/gone/stale.md`]: 'stale\n',
      'plugins/izzy-ds/hooks/hooks.json': '{}\n',
    });
    const run = sync(repo);
    expect(run.status, run.stderr).toBe(0);
    expect(copyOf(repo)).toBeNull();
    expect(existsSync(path.join(repo, COPY, 'gone'))).toBe(false);
    expect(readFileSync(path.join(repo, 'plugins/izzy-ds/hooks/hooks.json'), 'utf8')).toBe('{}\n');
    expect(run.stdout.split('\n').filter(Boolean)).toEqual([`removed ${COPY}/gone/stale.md`, `wrote ${COPY}/SKILL.md`, `wrote ${COPY}/reference/new.md`]);
    const again = sync(repo);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toBe(`${COPY} already matches skills/izzy-ds\n`);
  });

  it('creates the copy when there is none', () => {
    const repo = folder(source);
    expect(sync(repo).status).toBe(0);
    expect(copyOf(repo)).toBeNull();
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

describe('the plugin hook command', () => {
  type Handler = { type: string; command: string; args: string[] };
  const handler = (): Handler => (JSON.parse(pluginHooksJson()) as { hooks: { PostToolUse: [{ hooks: [Handler] }] } }).hooks.PostToolUse[0].hooks[0];
  // the stdin Claude Code sends a PostToolUse hook, shaped like its documented example (a test input)
  const stdinFor = (project: string) =>
    JSON.stringify({ hook_event_name: 'PostToolUse', cwd: project, tool_name: 'Write', tool_input: { file_path: path.join(project, 'Sources/A.swift') } });

  // Claude Code copies a plugin's folder into its cache and runs the command in exec form: no shell, each argument
  // as written once the two placeholders are replaced. The copy here is that cache, with a space in its path.
  function installed(): string {
    const cache = path.join(tempDir('izzy-ds-plugin-cache-'), 'plugin cache');
    cpSync(PLUGIN, cache, { recursive: true });
    return cache;
  }
  function project(files: Record<string, string> = {}): string {
    const dir = path.join(folder(Object.fromEntries(Object.entries(files).map(([rel, text]) => [`a project/${rel}`, text]))), 'a project');
    mkdirSync(dir, { recursive: true });
    return dir;
  }
  function runHook(dir: string, rest?: string[]) {
    const { command, args } = handler();
    const cache = installed();
    const filled = args.map((a) => a.replaceAll('${CLAUDE_PLUGIN_ROOT}', cache).replaceAll('${CLAUDE_PROJECT_DIR}', dir));
    expect(command).toBe('node');
    return spawnSync(process.execPath, rest === undefined ? filled : [...filled.slice(0, 2), ...rest], {
      cwd: dir,
      input: stdinFor(dir),
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir, CLAUDE_PLUGIN_ROOT: cache },
    });
  }
  const outcome = (r: ReturnType<typeof runHook>) => ({ status: r.status, stdout: r.stdout, stderr: r.stderr });
  const SILENT = { status: 0, stdout: '', stderr: '' };
  const CLI = IZZY_HOOK_MARKER; // node_modules/izzy-ds/dist/cli/index.js
  const MANIFEST = 'node_modules/izzy-ds/package.json';
  // a test-input CLI installed in a temp project in izzy-ds's place
  const withCli = (code: string) => project({ [MANIFEST]: '{"name":"izzy-ds","type":"module"}\n', [CLI]: code });

  it('keeps the kit marker, and is not a project handler to isKitHookHandler', () => {
    const entry = handler();
    expect(entry.args).toEqual([`\${CLAUDE_PLUGIN_ROOT}/${GUARD}`, `\${CLAUDE_PROJECT_DIR}/${CLI}`, 'hook', '--agent', 'claude-code', '--source', 'plugin']);
    expect(entry.args.some((a) => a.includes(IZZY_HOOK_MARKER))).toBe(true);
    // json-hook-strip (izzy-ds remove) and Task 21's self-skip match the project's handler only: never this one
    expect(isKitHookHandler(entry)).toBe(false);
    const projectEntry = { type: 'command', command: 'node', args: [`\${CLAUDE_PROJECT_DIR}/${CLI}`, 'hook', '--agent', 'claude-code', '--source', 'project'], timeout: 30 };
    expect(isKitHookHandler(projectEntry)).toBe(true);
  });

  it('says nothing and exits 0 in a project with no izzy-ds at all', () => {
    expect(outcome(runHook(project()))).toEqual(SILENT);
  });

  it('says nothing and exits 0 in a project with an izzy-ds config but no install', () => {
    expect(outcome(runHook(project({ '.izzy-ds/config.json': '{}\n' })))).toEqual(SILENT);
  });

  it('says nothing and exits 0 when the installed package has no built command', () => {
    expect(outcome(runHook(project({ [MANIFEST]: '{"name":"izzy-ds"}\n' })))).toEqual(SILENT);
  });

  it('says nothing and exits 0 when node_modules/izzy-ds is a link to nothing', () => {
    const dir = project();
    mkdirSync(path.join(dir, 'node_modules'));
    symlinkSync(path.join(dir, 'gone'), path.join(dir, 'node_modules/izzy-ds'), 'junction');
    expect(outcome(runHook(dir))).toEqual(SILENT);
  });

  // an install that can't be read is not an absent one (root reads it anyway)
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('fails visibly when the command cannot be looked up', () => {
    const dir = withCli('process.stdout.write("ran");\n');
    const folderOfIt = path.join(dir, 'node_modules/izzy-ds');
    chmodSync(folderOfIt, 0o000);
    try {
      const run = runHook(dir);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toMatch(/EACCES/);
    } finally {
      chmodSync(folderOfIt, 0o755);
    }
  });

  it('looks only under the project, never in a folder above it', () => {
    const parent = folder({ [MANIFEST]: '{"name":"izzy-ds","type":"module"}\n', [CLI]: 'process.stdout.write("found above");\n', 'child/a.txt': '' });
    expect(outcome(runHook(path.join(parent, 'child')))).toEqual(SILENT);
  });

  /** The project's own install of this checkout's build, as a link, which is what a package manager can leave. */
  function realInstall(): string {
    expect(existsSync(path.join(ROOT, 'dist/cli/index.js')), 'run `npm run build` first').toBe(true);
    const dir = project();
    mkdirSync(path.join(dir, 'node_modules'));
    symlinkSync(ROOT, path.join(dir, 'node_modules/izzy-ds'), 'junction');
    return dir;
  }

  it('says nothing and exits 0 with the real built CLI in a project with no izzy-ds config', () => {
    expect(outcome(runHook(realInstall()))).toEqual(SILENT);
  });

  it('gives the real built CLI its own arguments', () => {
    const dir = realInstall();
    const run = runHook(dir, ['--version']);
    expect(outcome(run)).toEqual({ status: 0, stdout: `${pkg.version}\n`, stderr: '' });
  });

  it('hands over argv, stdin, stdout, stderr and the exit code as `node <cli>` has them', () => {
    const dir = withCli(
      "import { readFileSync } from 'node:fs';\n" +
        'process.stdout.write(JSON.stringify({ argv: process.argv.slice(1), execArgv: process.execArgv, stdin: readFileSync(0, "utf8") }));\n' +
        'process.stderr.write("on stderr\\n");\n' +
        'process.exitCode = 2;\n',
    );
    const run = runHook(dir);
    expect(run.status).toBe(2);
    expect(run.stderr).toBe('on stderr\n');
    expect(JSON.parse(run.stdout)).toEqual({
      argv: [`${dir}/${CLI}`, 'hook', '--agent', 'claude-code', '--source', 'plugin'],
      execArgv: [],
      stdin: stdinFor(dir),
    });
  });

  // A broken install stays visible: the guard is silent only when there is no file to run.
  const broken: [string, string, RegExp][] = [
    ['throws', 'throw new Error("broken install (test input)");\n', /broken install \(test input\)/],
    ['imports a missing module', 'import "./not-there.js";\n', /Cannot find module/],
    ['does not parse', 'const = ;\n', /SyntaxError/],
    ['rejects', 'await Promise.reject(new Error("rejected (test input)"));\n', /rejected \(test input\)/],
  ];
  for (const [what, code, message] of broken) {
    it(`shows an installed command that ${what}, with the exit code \`node <cli>\` gives`, () => {
      const dir = withCli(code);
      const direct = spawnSync(process.execPath, [path.join(dir, CLI), 'hook'], { cwd: dir, input: '', encoding: 'utf8' });
      const run = runHook(dir);
      expect(direct.status).not.toBe(0);
      expect(run.status).toBe(direct.status);
      expect(run.stderr).toMatch(message);
      expect(run.stdout).toBe(direct.stdout);
    });
  }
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
