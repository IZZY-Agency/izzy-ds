// Issue #309: the stopped runs whose next run has something to say, one for each kind of report. Every plan and file is a test input.
import { existsSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { applyCommand, type ApplyCliOptions } from '../../../src/cli/commands/apply.js';
import { sha256 } from '../../../src/core/safe-fs.js';
import { applyPlan, rollbackPending } from '../../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../../src/lifecycle/plan/journal.js';
import { saveManifest } from '../../../src/lifecycle/plan/manifest.js';
import { backupPath, stagingDir } from '../../../src/lifecycle/plan/paths.js';
import { draftedState } from '../../../src/lifecycle/plan/plan-file.js';
import type { CommandRunner } from '../../../src/lifecycle/plan/run.js';
import type { ApplyStep, Plan } from '../../../src/lifecycle/plan/types.js';
import { fakeIO, writeRepoFile } from '../../support/repo.js';
import { applyOpts, draft, fakeRunner, planned, stopAt, type Fixture } from './apply-fixture.js';

type When = NonNullable<Parameters<typeof stopAt>[3]>;
const at = (f: Fixture, rel: string) => path.join(f.root, ...rel.split('/'));
const scope = (f: Fixture) => [f.root, f.home].flatMap((d) => [d, realpathSync.native(d)]);
const JOURNAL = '.izzy-ds/journal.json';
const KIT = '.claude/skills/izzy-ds/SKILL.md';
const KEPT_NOTE = /\/kept\.txt$/; // the note in a kept staging folder: a person can write in it
const FILES = [KIT, 'docs/x.md', 'docs/y.md', 'docs/new.md', JOURNAL, '.izzy-ds/manifest.json'];
/** The files a report's run may change, as they are now. */
export const filesOf = (f: Fixture): (string | null)[] => {
  const staging = at(f, '.izzy-ds/staging');
  const notes = existsSync(staging) ? (readdirSync(staging, { recursive: true }) as string[]).map((n) => n.split(path.sep).join('/')).filter((n) => KEPT_NOTE.test(n)) : [];
  return [...FILES, ...notes.sort().map((n) => `.izzy-ds/staging/${n}`)].map((rel) => (existsSync(at(f, rel)) ? readFileSync(at(f, rel), 'utf8') : null));
};

/** `izzy-ds apply …` as the CLI runs it: what it has printed so far, and its exit code once it ended. */
export const cliRun = (f: Fixture, opts: ApplyCliOptions, install?: ReportCase['install']) => {
  const io = fakeIO(f.root, f.env);
  let ran = false;
  const runner: CommandRunner = async () => {
    const r = await install!(f);
    ran = true; // it has written all it writes
    return r;
  };
  const ended = applyCommand(opts, io, { runner: install === undefined ? fakeRunner().runner : runner });
  return { ended, said: () => [...io.stdout, ...io.stderr].join(''), ran: () => ran };
};
/** What a run said, but for the list of files it put back: that is no news for a run that finds them put back already. */
export const reportOf = (said: string): string[] => said.split('\n').filter((l) => l !== '' && !/^izzy-ds apply --rollback: restored |^ {2}\S/.test(l));

const EDITS: ApplyStep[] = [
  { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' },
  { kind: 'integrate', path: 'docs/y.md', before: 'y\n', after: 'y2\n', description: 'edit' },
  { kind: 'create', path: 'docs/new.md', contents: 'new\n', owner: 'project' },
];
const INSTALL: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const LEFT = "npm install, and the rollback doesn't undo what it may have written in node_modules";
const stopApply = async (f: Fixture, p: Plan, when: When, after = true) => {
  const { stopped, end } = await stopAt(scope(f), { n: 1, after }, () => applyPlan(f.root, applyOpts(f, p, { consented: true })), when);
  expect(stopped, String(end !== undefined && 'error' in end ? end.error : JSON.stringify(end))).toBe(true);
};
const begun = async (f: Fixture, steps: ApplyStep[] = EDITS): Promise<Plan> => {
  await writeRepoFile(f.root, 'docs/x.md', 'x\n');
  await writeRepoFile(f.root, 'docs/y.md', 'y\n');
  return planned(f, draft('init', steps, steps === EDITS ? {} : { packageManager: 'npm' }));
};
const wrote = (rel: string): When => (op, args) => op === 'rename' && args[1]!.endsWith(rel);
const savedJournal: When = (op, args) => op === 'rename' && args[1]!.endsWith(path.join('.izzy-ds', 'journal.json')) && !readFileSync(args[0]!, 'utf8').includes('"pending": {');
/** The record's last write: the file goes, as it holds this transaction alone. */
export const dropsRecord: When = (op, args) => op === 'unlink' && path.basename(args[0]!) === 'pending.json' && !path.dirname(args[0]!).endsWith('.lock');

export interface ReportCase {
  name: string;
  /** The state a stopped run left; the run whose report is asked for is then `opts`. */
  start: (f: Fixture) => Promise<unknown>;
  opts?: ApplyCliOptions;
  code: number;
  says: string;
  /** What the next run must say again: the whole report, or the part of it that is news to a rollback. */
  again?: string;
  /** How the next `--rollback` ends and what it says, when that isn't the same: `apply` says that nothing was applied, a rollback that it is done. */
  next?: { code: number; says: string };
  /** What the run's own command does (a test input), for a run that starts one. */
  install?: (f: Fixture) => Promise<{ code: number; stderr: string }>;
}
const changedByTheTeam = async (f: Fixture) => {
  const p = await begun(f);
  await stopApply(f, p, wrote('new.md'));
  writeFileSync(at(f, 'docs/x.md'), 'the team\n');
  return p;
};
const sweepsCopies = (p: Plan): When => (op, args) => op === 'rm' && args[0]!.endsWith(path.basename(stagingDir(p.digest)));
/** Stopped before its copies went, one of them and the journal lost since. */
const lostACopy = async (f: Fixture): Promise<Plan> => {
  const p = await begun(f);
  await stopApply(f, p, sweepsCopies(p), false);
  rmSync(at(f, backupPath(p.digest, 'docs/x.md')));
  rmSync(at(f, JOURNAL));
  return p;
};
const savesListing: When = (op, args) => op === 'rename' && path.basename(args[1]!) === 'pending.json' && !path.dirname(args[1]!).endsWith('.lock') && readFileSync(args[0]!, 'utf8').includes('"listed"');
export const KEPT = 'docs/x.md: changed since the apply stopped; izzy-ds kept your version';
export const REPORTS: ReportCase[] = [
  { name: 'what it kept', start: changedByTheTeam, code: 2, says: `the rollback finished, but izzy-ds kept files that changed since the apply stopped: ${KEPT}` },
  {
    name: 'what the commands may have left',
    start: async (f) => {
      await stopApply(f, await begun(f, [...EDITS, INSTALL]), savedJournal, false);
      await writeRepoFile(f.root, 'node_modules/.package-lock.json', '{}\n'); // test input: what the install would have left
    },
    code: 0,
    says: "step 4 may have run npm install, and the rollback doesn't undo what it may have written in node_modules",
  },
  {
    name: 'a listing',
    start: lostACopy,
    code: 2,
    says: 'may have been applied in full, but',
  },
  {
    name: 'a remove finished with its state files kept',
    start: async (f) => {
      await writeRepoFile(f.root, KIT, 'x\n');
      await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [KIT]: { digest: sha256('x\n'), source: null } }, blocks: {} });
      const p = await planned(f, draft('remove', [{ kind: 'delete', path: KIT, digest: sha256('x\n'), description: 'retired' }], { drafted: await draftedState(f.root) }));
      expect(p.conflicts).toEqual([]);
      await stopApply(f, p, savedJournal);
      const journal = await loadJournal(f.root);
      const theirs = { ...journal.entries[0]!, id: `sha256:${'d'.repeat(64)}`, command: 'init' }; // test input: a teammate's, merged in
      writeFileSync(at(f, JOURNAL), JSON.stringify({ ...journal, entries: [...journal.entries, theirs] }));
    },
    code: 2,
    says: 'was applied, but .izzy-ds/journal.json changed since',
  },
  {
    name: 'what `apply` kept when it finished an interrupted rollback',
    start: async (f) => {
      await changedByTheTeam(f);
      expect((await stopAt(scope(f), { n: 1, after: true }, () => rollbackPending(f.root, f.env), wrote('y.md'))).stopped).toBe(true);
    },
    opts: { yes: true },
    code: 2,
    says: 'the last apply of this plan failed and its rollback was interrupted',
    again: KEPT,
  },
  {
    name: 'an interrupted rollback `apply` finished, nothing kept',
    start: async (f) => {
      await stopApply(f, await begun(f), wrote('new.md'));
      expect((await stopAt(scope(f), { n: 1, after: true }, () => rollbackPending(f.root, f.env), wrote('y.md'))).stopped).toBe(true);
    },
    opts: { yes: true },
    code: 2,
    says: 'the last apply of this plan failed and its rollback was interrupted',
    next: { code: 0, says: 'izzy-ds apply --rollback: restored ' },
  },
  {
    name: "an apply's own rollback",
    start: (f) => begun(f, [...EDITS, INSTALL]),
    install: async (f) => {
      await writeRepoFile(f.root, 'node_modules/.package-lock.json', '{}\n');
      return { code: 1, stderr: 'test input' };
    },
    opts: { yes: true },
    code: 2,
    says: 'step 4 failed: npm install exited with code 1',
    again: LEFT,
    next: { code: 0, says: LEFT },
  },
  {
    // the run that says it again writes the note before the record goes (review 2 of #335)
    name: 'a listing whose note was deleted before it was said again',
    start: async (f) => {
      const p = await lostACopy(f);
      expect((await stopAt(scope(f), { n: 1, after: true }, () => rollbackPending(f.root, f.env), savesListing)).stopped).toBe(true);
      rmSync(at(f, `${stagingDir(p.digest)}/.izzy-ds/kept.txt`));
    },
    code: 2,
    says: 'may have been applied in full, but',
  },
  {
    name: 'an apply that only made files, undone with its staging folder gone',
    start: async (f) => {
      const p = await begun(f, EDITS.slice(2));
      await stopApply(f, p, sweepsCopies(p));
      rmSync(at(f, JOURNAL));
    },
    code: 0,
    says: 'izzy-ds apply --rollback: restored 2 files',
    next: { code: 0, says: 'izzy-ds apply --rollback: restored ' },
  },
];
