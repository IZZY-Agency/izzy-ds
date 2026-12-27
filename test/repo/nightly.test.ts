// The nightly workflow (issue #135): the tests that take too long for a pull request, on a schedule in a file of its own,
// so that a red night holds up no release (release.yml asks for a green ci.yml). Its last job opens the issue.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

interface Step { id?: string; uses?: string; run?: string; if?: string; env?: Record<string, string>; with?: Record<string, unknown>; 'timeout-minutes'?: number; 'continue-on-error'?: unknown }
interface Job { 'runs-on': string; container?: { image: string; options: string }; needs?: string[]; if?: string; permissions?: unknown; concurrency?: unknown; strategy?: { 'fail-fast'?: boolean; matrix: { file: string[] } }; 'timeout-minutes': number; steps: Step[] }
const raw = readFileSync('.github/workflows/nightly.yml', 'utf8');
const nightly = parse(raw) as { on: Record<string, unknown>; permissions: unknown; jobs: Record<string, Job> };
const { report, ...tests } = nightly.jobs as { report: Job } & Record<string, Job>;
const at = (job: Job, what: (s: Step) => boolean) => job.steps.findIndex(what);

describe('nightly.yml', () => {
  it('runs every night and by hand, on nothing else', () => {
    expect(Object.keys(nightly.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
    expect(nightly.on.schedule).toEqual([{ cron: expect.stringMatching(/^\d+ \d+ \* \* \*$/) }]);
  });

  it('may write issues, in the job that reports, and nothing else', () => {
    expect(nightly.permissions).toEqual({ contents: 'read' });
    expect(report.permissions).toEqual({ contents: 'read', issues: 'write' });
    for (const job of Object.values(tests)) expect(job.permissions).toBeUndefined();
  });

  it('stops no file because another one failed, and each before GitHub stops its job, so that its result is handed on', () => {
    for (const job of Object.values(tests)) {
      expect(job['runs-on']).toBe('ubuntu-24.04');
      expect(job.strategy?.['fail-fast']).toBe(false);
      const run = job.steps.find((s) => s.id === 'tests')!;
      expect(run['timeout-minutes']!).toBeLessThan(job['timeout-minutes']);
      expect(job['timeout-minutes']).toBeLessThanOrEqual(360);
    }
  });

  it('hands on the result of each file, whatever it was', () => {
    for (const job of Object.values(tests)) {
      const [ran, wrote, sent] = [at(job, (s) => s.id === 'tests'), at(job, (s) => s.run?.includes('job.json') === true), at(job, (s) => s.uses?.startsWith('actions/upload-artifact@') === true)];
      expect([ran > -1, wrote > ran, sent > wrote]).toEqual([true, true, true]);
      expect(job.steps[ran]!.run).toContain('--outputFile.json=nightly/vitest.json');
      expect(job.steps[wrote]!.env).toEqual({ FILE: '${{ matrix.file }}', OUTCOME: '${{ steps.tests.outcome }}' });
      for (const n of [wrote, sent]) expect(job.steps[n]!.if).toBe('${{ !cancelled() }}');
      for (const s of job.steps) expect(s['continue-on-error']).toBeUndefined();
      expect(job.steps[sent]!.with).toMatchObject({ path: 'nightly/', 'if-no-files-found': 'error', overwrite: true });
    }
  });

  it('runs the tests that need root in a container of the repository\'s Node, made ready before anything else runs there', () => {
    const { container, steps } = tests['root-tests']!;
    expect(container!.image).toMatch(new RegExp(`^node:${readFileSync('.nvmrc', 'utf8').trim()}-bookworm-slim@sha256:[0-9a-f]{64}$`));
    // for the overlayfs mount of the set-up, and the bind mount of a test
    expect(container!.options).toBe('--cap-add SYS_ADMIN --security-opt apparmor=unconfined');
    expect(steps.find((s) => s.run !== undefined)!.run).toBe('sh scripts/nightly-root-container.sh');
    // GitHub sets HOME to a folder of the runner's account, where izzy-ds rightly keeps nothing for root
    expect(steps.find((s) => s.id === 'tests')!.run).toMatch(/^HOME=\/root /);
    for (const [name, job] of Object.entries(tests)) if (name !== 'root-tests') expect(job.container).toBeUndefined();
  });

  it('runs the tests of a file system with no birth time on one, checked before anything else runs', () => {
    const { steps } = tests['no-birth-time']!;
    const mount = steps.find((s) => s.run !== undefined)!.run!;
    expect(mount).toContain('mkfs.ext4 -q -I 128 '); // an inode of 128 bytes has no room for a creation time
    expect(mount.trim().split('\n').at(-1)).toBe('[ "$(stat -c %W /mnt/no-birth-time/probe)" = 0 ]');
    // with the variable a test on another disk fails, where without it it would skip itself
    expect(steps.find((s) => s.id === 'tests')!.run).toMatch(/^TMPDIR=\/mnt\/no-birth-time IZZY_NO_BIRTH_TIME=1 npx vitest run /);
  });

  // a schedule's ref is the default branch; a run by hand on another one proves that branch's work, and its result is read there
  it('opens or continues an issue for the default branch alone, never for a run by hand on another branch', () => {
    expect(report.if).toBe("${{ !cancelled() && github.ref == 'refs/heads/main' }}");
    for (const job of Object.values(tests)) expect(job.if).toBeUndefined();
  });

  it('reports after every job, red ones included, on every file they run', () => {
    expect(report.needs).toEqual(Object.keys(tests));
    expect(report.if).toMatch(/^\$\{\{ !cancelled\(\) && /);
    const step = report.steps.at(-1)!;
    expect(step.run).toBe('node scripts/nightly-issues.mjs nightly');
    expect(step.env!.FILES!.trim().split(/\s+/)).toEqual(Object.values(tests).flatMap((j) => j.strategy!.matrix.file));
    // two nights that report at once would each find no open issue
    expect(report.concurrency).toEqual({ group: 'nightly-report', 'cancel-in-progress': false, queue: 'max' });
  });
});
