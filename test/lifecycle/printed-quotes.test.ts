// Issue #325. Invariant: a path in a command izzy-ds prints is one word of the shell its reader pastes it into, whatever the
// folder's name holds: PowerShell on Windows (an apostrophe is doubled), a POSIX shell elsewhere. Every repo, folder name
// and plan is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { untrackCommand } from '../../src/check/git.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { applyPlan, assertMayPlan, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { renderPlanDiff } from '../../src/lifecycle/plan/diff.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { MANIFEST_PATH, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { limit } from '../helpers/limits.js';
import { tempDir } from '../helpers/temp.js';
import { git, initRepo, isolateGit } from '../support/git.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, planned, releaseStops, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { runPrinted } from './helpers/printed-shell.js';

// The reader's platform, given to the one place that picks the shell (printShell). process.platform itself stays: the
// records of an apply are kept where this machine's own platform keeps them.
const reader = vi.hoisted(() => ({ platform: process.platform as NodeJS.Platform }));
vi.mock(import('../../src/lifecycle/shell.js'), async (original) => {
  const m = await original();
  const shellOf = () => m.printShell(reader.platform);
  return {
    ...m,
    printShell: (platform = reader.platform) => m.printShell(platform),
    printedWord: (s, shell = shellOf()) => m.printedWord(s, shell),
    printedUnless: (plain, s, shell = shellOf()) => m.printedUnless(plain, s, shell),
  };
});

const HOST = process.platform;
let undo = () => {};
beforeEach(() => {
  isolateGit();
  undo = selfReadsAsDead(); // a stopped run's lock reads as a killed run's
});
afterEach(async () => {
  reader.platform = HOST;
  undo();
  await releaseStops();
});

const FOLDERS = ["O'Brien", 'My App'];
const PLATFORMS = ['linux', 'win32'] as const;
const CASES = PLATFORMS.flatMap((platform) => FOLDERS.map((folder) => [platform, folder] as const));
/** `s` in quotes: each apostrophe `'\''` for a POSIX shell, `''` for PowerShell (about_Quoting_Rules). */
const q = (s: string, platform: NodeJS.Platform) => `'${s.replaceAll("'", platform === 'win32' ? "''" : "'\\''")}'`;
/** An empty folder of that name, by its real path. */
function folderNamed(name: string): string {
  const dir = path.join(fs.realpathSync.native(tempDir('izzy-ds-quotes-')), name);
  fs.mkdirSync(dir);
  return dir;
}
/** A git repository in `dir`, which holds one committed file. */
function repoIn(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), '# test input\n');
  initRepo(dir);
  return dir;
}
const caught = (p: Promise<unknown>): Promise<string> => p.then((r) => `finished ${JSON.stringify(r)}`, (e: unknown) => (e as Error).message);

describe('the command that untracks a committed node_modules', { timeout: limit(60_000) }, () => {
  it.each(CASES)('printed for %s, a folder named %s: an enclosing repository, a nested one, this one', (platform, folder) => {
    const top = repoIn(folderNamed(folder));
    repoIn(path.join(top, folder));
    reader.platform = platform;
    const tracked = `web ${folder}/node_modules/x/index.mjs`;
    expect(untrackCommand(top, { path: '', unlisted: false, enclosing: { top, path: tracked } })).toBe(`git -C ${q(top, platform)} rm -r --cached ${q(`web ${folder}/node_modules/x`, platform)}`);
    expect(untrackCommand(top, { path: `${folder}/${tracked}`, unlisted: false })).toBe(`git -C ${q(folder, platform)} rm -r --cached ${q(`web ${folder}/node_modules/x`, platform)}`);
    expect(untrackCommand(top, { path: tracked, unlisted: false })).toBe(`git rm -r --cached ${q(`:(top)web ${folder}/node_modules/x`, platform)}`);
  });

  it('leaves bare for a POSIX shell what it left bare before, and quotes it for PowerShell', () => {
    const top = repoIn(folderNamed('top'));
    repoIn(path.join(top, 'app'));
    const printed = (platform: NodeJS.Platform) => {
      reader.platform = platform;
      return untrackCommand(top, { path: 'app/@a=b,c:d%e+f_g/node_modules/x/index.mjs', unlisted: false });
    };
    expect(printed('linux')).toBe('git -C app rm -r --cached @a=b,c:d%e+f_g/node_modules/x');
    expect(printed('win32')).toBe("git -C app rm -r --cached '@a=b,c:d%e+f_g/node_modules/x'");
  });

  // issue #27: the terminal shows a control or bidi character as visible `\\uXXXX` text, so a word that held one raw named
  // another path once it was printed
  it.each([
    ['linux', `git rm -r --cached ':(top)a'"$(printf '\\033')"'b'"$(printf '\\342\\200\\256')"'c/node_modules/x'`],
    ['win32', 'git rm -r --cached ":(top)a$([char]0x001b)b$([char]0x202e)c/node_modules/x"'],
  ] as const)('printed for %s: a control and a bidi character are written as the shell reads them back', (platform, command) => {
    reader.platform = platform;
    expect(untrackCommand(repoIn(folderNamed('top')), { path: 'a\u001bb\u202ec/node_modules/x/index.mjs', unlisted: false })).toBe(command);
  });

  // sh here and on Linux, Windows PowerShell on CI's Windows job
  it.each(FOLDERS)("run in this machine's own shell, a folder named %s: git untracks that folder", async (folder) => {
    const top = repoIn(folderNamed(folder));
    const nested = repoIn(path.join(top, folder));
    const file = `web ${folder}/node_modules/x/index.mjs`;
    for (const repo of [top, nested]) {
      await writeRepoFile(repo, file, 'test input\n');
      git(repo, 'add', '-f', '--', file);
    }
    const listed = (repo: string) => git(repo, 'ls-files', '--', file).trim();
    expect([listed(top), listed(nested)]).not.toContain('');
    runPrinted(untrackCommand(top, { path: `${folder}/${file}`, unlisted: false }), top);
    expect([listed(top) === '', listed(nested)]).toEqual([false, '']);
    runPrinted(untrackCommand(top, { path: file, unlisted: false }), top);
    expect(listed(top)).toBe('');
    git(top, 'add', '-f', '--', file);
    runPrinted(untrackCommand(top, { path: '', unlisted: false, enclosing: { top, path: file } }), tempDir('izzy-ds-elsewhere-'));
    expect(listed(top)).toBe('');
  });
});

describe('the ways out of a remove izzy-ds does not finish', { timeout: limit(60_000) }, () => {
  const KIT = '.agents/skills/izzy-ds/SKILL.md';
  const fixture = (folder: string): Fixture => {
    const root = folderNamed(folder);
    const home = tempDir('izzy-ds-user-');
    return { root, home, env: { XDG_CONFIG_HOME: path.join(home, 'config') } };
  };
  const at = (f: Fixture, rel: string) => path.join(f.root, ...rel.split('/'));
  /** A remove of one kit file, stopped right after the journal that lists it was saved. */
  async function stoppedRemove(f: Fixture): Promise<Plan> {
    await writeRepoFile(f.root, KIT, 'old\n');
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [KIT]: { digest: sha256('old\n'), source: null } }, blocks: {} });
    const plan = await planned(f, draft('remove', [{ kind: 'delete', path: KIT, digest: sha256('old\n'), description: 'retired' }]));
    const pending = () => fs.existsSync(at(f, JOURNAL_PATH)) && (JSON.parse(fs.readFileSync(at(f, JOURNAL_PATH), 'utf8')) as { pending: unknown }).pending !== null;
    const { stopped } = await stopAt([f.root], { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan, { consented: true })), (op, a) => op === 'rename' && a.at(-1)!.endsWith(path.join('.izzy-ds', 'journal.json')) && pending());
    expect(stopped).toBe(true);
    return plan;
  }
  const respell = (f: Fixture, rel: string) => fs.writeFileSync(at(f, rel), `${fs.readFileSync(at(f, rel), 'utf8')}\n`);

  it.each(CASES)('printed for %s, a folder named %s: a remove with no record', async (platform, folder) => {
    const f = fixture(folder);
    await stoppedRemove(f);
    reader.platform = platform;
    const elsewhere = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') }; // another user's: no record
    expect(await caught(assertMayPlan(f.root, elsewhere))).toContain(
      `To finish the removal, delete ${q(at(f, JOURNAL_PATH), platform)} and ${q(at(f, MANIFEST_PATH), platform)} yourself; to keep izzy-ds set up, ` +
        `bring both back from git as they were before that entry: git -C ${q(f.root, platform)} checkout HEAD -- ${JOURNAL_PATH} ${MANIFEST_PATH}`,
    );
  });

  it.each(CASES)('printed for %s, a folder named %s: the journal changed since', async (platform, folder) => {
    const f = fixture(folder);
    await stoppedRemove(f);
    respell(f, JOURNAL_PATH);
    reader.platform = platform;
    expect(await caught(rollbackPending(f.root, f.env))).toContain(`To finish the removal, delete ${q(at(f, JOURNAL_PATH), platform)} and ${q(at(f, MANIFEST_PATH), platform)} yourself; to set izzy-ds up again`);
  });

  it.each(CASES)('printed for %s, a folder named %s: the manifest changed since', async (platform, folder) => {
    const f = fixture(folder);
    await stoppedRemove(f);
    respell(f, MANIFEST_PATH);
    reader.platform = platform;
    expect(await caught(rollbackPending(f.root, f.env))).toContain(`save what you need from it, delete ${q(at(f, MANIFEST_PATH), platform)} and run `);
  });

  it.each(FOLDERS)("run in this machine's own shell, a folder named %s: both files are back as committed", async (folder) => {
    const f = fixture(folder);
    repoIn(f.root);
    await writeRepoFile(f.root, JOURNAL_PATH, '{"version":1,"entries":[],"pending":null}\n');
    await stoppedRemove(f);
    git(f.root, 'add', '-f', '--', JOURNAL_PATH, MANIFEST_PATH);
    git(f.root, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'test input');
    const committed = [JOURNAL_PATH, MANIFEST_PATH].map((rel) => fs.readFileSync(at(f, rel), 'utf8'));
    respell(f, JOURNAL_PATH);
    expect((await loadJournal(f.root)).entries).toHaveLength(1);
    const said = await caught(assertMayPlan(f.root, { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') }));
    fs.rmSync(at(f, MANIFEST_PATH));
    runPrinted(said.slice(said.indexOf('git -C ')), tempDir('izzy-ds-elsewhere-'));
    expect([JOURNAL_PATH, MANIFEST_PATH].map((rel) => fs.readFileSync(at(f, rel), 'utf8'))).toEqual(committed);
  });
});

describe("the plan preview's run step", { timeout: limit(60_000) }, () => {
  it.each(CASES)('printed for %s, a project named %s', async (platform, folder) => {
    const plan: Plan = { ...draft('init', []), steps: [], digest: 'd', notes: [], next: [], hooks: [], conflicts: [] } as never;
    const steps: Plan['steps'] = [
      { kind: 'run', command: ['xcodebuild', '-resolvePackageDependencies', '-project', `${folder}.xcodeproj`], description: 'resolve' },
      { kind: 'run', command: ['npx', 'impeccable@4.7.0', 'install', '--providers=claude,codex'], description: 'install' },
    ];
    reader.platform = platform;
    const out = await renderPlanDiff(folderNamed('top'), { ...plan, steps });
    expect(out).toContain(`$ xcodebuild -resolvePackageDependencies -project ${q(`${folder}.xcodeproj`, platform)}\n`);
    expect(out).toContain('$ npx impeccable@4.7.0 install --providers=claude,codex\n'); // the run allowlist's characters, as they are
  });
});
