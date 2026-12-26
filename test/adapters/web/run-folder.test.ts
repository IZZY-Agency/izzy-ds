// Codex review of PR #29, F05 and F02: each rendered run has its own folder under .izzy-ds/cache/web/runs, and its
// Playwright config points every path there. The folders and names here are test inputs in a temp root.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RUNS_DIR, runLayout } from '../../../src/adapters/web/rendered/plan-file.js';
import { newRun } from '../../../src/adapters/web/rendered/run-folder.js';
import { KIT_CONFIG, runConfig, sweepRuns } from '../../../src/adapters/web/rendered/run-rendered.js';
import { sha256 } from '../../../src/core/safe-fs.js';
import { tempDir } from '../../helpers/temp.js';

const host = sha256(hostname()).slice('sha256:'.length, 'sha256:'.length + 8);
// a pid whose process has ended: a node that exits at once
const deadPid = (): number => spawnSync(process.execPath, ['-e', '0']).pid!;

describe('newRun', () => {
  it('names a new folder each time, under the runs folder', () => {
    const a = newRun();
    const b = newRun();
    expect(a.dir).not.toBe(b.dir);
    expect(a.dir.startsWith(`${RUNS_DIR}/${host}-${process.pid}-`)).toBe(true);
    expect(a.plan).toBe(`${a.dir}/plan.json`);
  });
});

describe('sweepRuns', () => {
  it("removes only this host's folders whose process is gone", async () => {
    const root = tempDir('izzy-runs-');
    const runs = path.join(root, RUNS_DIR);
    const dead = `${host}-${deadPid()}-0000aaaa`;
    const mine = `${host}-${process.pid}-0000bbbb`;
    const otherHost = `${host === '00000000' ? '11111111' : '00000000'}-${deadPid()}-0000cccc`;
    const notARun = 'notes';
    for (const n of [dead, mine, otherHost, notARun]) {
      mkdirSync(path.join(runs, n, 'test-results/x'), { recursive: true });
      writeFileSync(path.join(runs, n, 'test-results/x/a.png'), 'test input');
    }
    await sweepRuns(root);
    expect(readdirSync(runs).sort()).toEqual([mine, notARun, otherHost].sort());
  });

  it('is no error without a runs folder', async () => {
    const root = tempDir('izzy-runs-');
    await expect(sweepRuns(root)).resolves.toBeUndefined();
    expect(existsSync(path.join(root, RUNS_DIR))).toBe(false);
  });
});

describe('runConfig', () => {
  const root = realpathSync(tempDir('izzy-runs-')); // the config names real paths
  mkdirSync(path.join(root, path.dirname(KIT_CONFIG)), { recursive: true });
  writeFileSync(path.join(root, KIT_CONFIG), 'export default {};\n'); // test input: an installed kit config
  const run = runLayout(`${host}-1-0000dddd`);
  mkdirSync(path.join(root, run.dir), { recursive: true });

  it('a check keeps the kit config and gives this run its own output and report', async () => {
    const text = await runConfig(root, run, false);
    expect(text).toContain('...kit,');
    expect(text).toContain(JSON.stringify(path.join(root, run.output)));
    expect(text).toContain(JSON.stringify(path.join(root, run.report)));
    expect(text).not.toContain('snapshotPathTemplate');
  });

  it('an update writes its screenshots into the run folder, never into the committed screenshots folder', async () => {
    const text = await runConfig(root, run, true);
    expect(text).toContain(`snapshotPathTemplate: ${JSON.stringify(`${path.join(root, run.shots)}${path.sep}{arg}{ext}`)}`);
  });
});
