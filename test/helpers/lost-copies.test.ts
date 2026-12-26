import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { COPY_AGAIN, readEmulatorRun } from '../../src/adapters/android/copy-again.js';
import { ADDITIONAL_OUTPUT } from '../../src/adapters/android/emulator.js';
import type { ProcessResult, Runner } from '../../src/adapters/android/exec.js';
import { ReadBudget, resultFile } from '../../src/adapters/android/render-results.js';
import { copyPlaces } from './copy-places.js';
import { CHOOSE_MS, COLLECT_MS, copiesLostFilesAgain, LOST_COPIES_MS } from './lost-copies.js';
import { tempDir } from './temp.js';

const REAL = path.resolve(import.meta.dirname, '../fixtures/android/rendered/emulator-run'); // real files: see its README
const RUN = '62b1c6ed-6230-b2fe9649';
const PLAN = readdirSync(REAL).find((n) => n.startsWith('planned-'))!;
const CONNECTED = `app/build/${ADDITIONAL_OUTPUT}/debugAndroidTest/connected`;
const ok: ProcessResult = { code: 0, stdout: '', stderr: '', timedOut: false, cut: [] };

/** A build whose copy of the run lost what `lose` takes, before the contract test reads it, and a device that holds it whole. */
async function contract(lose: (host: string) => void, meanwhile: (host: string) => void = () => undefined): Promise<string> {
  const root = tempDir('izzy-ds-contract-');
  const device = path.join(tempDir('izzy-ds-device-'), RUN);
  cpSync(REAL, device, { recursive: true });
  rmSync(path.join(device, 'README.md'));
  // test input: the real plan with only the units whose real results are in the fixture, so that a copy can be whole
  const plan = JSON.parse(readFileSync(path.join(device, PLAN), 'utf8')) as { planned: { component: string; state: string; matrixKey: string }[] };
  const have = new Set(readdirSync(path.join(device, 'results')).map((n) => `results/${n}`));
  writeFileSync(path.join(device, PLAN), JSON.stringify({ ...plan, planned: plan.planned.filter((u) => have.has(resultFile(u.component, u.state, u.matrixKey))) }));
  const host = path.join(root, CONNECTED, 'test(AVD) - 15/izzy-ds', RUN);
  mkdirSync(path.dirname(host), { recursive: true });
  cpSync(device, host, { recursive: true });
  lose(host);
  const run: Runner = async (_cmd, args) => {
    if (args[2] === 'pull') cpSync(device, path.join(args[4]!, RUN), { recursive: true });
    return ok;
  };
  const place = copyPlaces(root, 'app/build');
  const collect = () => readEmulatorRun({ run, env: {}, cwd: root, serial: 'emulator-5554' }, { root, buildDir: 'app/build', variant: 'debug', runId: RUN, into: place(), intact: async () => true }, new ReadBudget(), { ...COPY_AGAIN, pauseMs: 0 });
  const { read } = await collect();
  let collected = 0;
  return copiesLostFilesAgain({ root, connected: CONNECTED, run: RUN, read, collect: async () => {
    const got = await collect();
    if ((collected += 1) === 1) meanwhile(host);
    return got;
  } });
}

// review 1 of #259, finding 4: when Gradle's copy loses files by itself, the setup copies them again, and these steps failed
describe('copiesLostFilesAgain: the steps of the contract test on a device (#258)', () => {
  it.each<[string, (host: string) => void]>([
    ['nothing', () => undefined],
    ['the whole folder of the run', (host) => rmSync(host, { recursive: true })],
    ["the device's folder too", (host) => rmSync(path.dirname(path.dirname(host)), { recursive: true })],
    ['only the plan', (host) => rmSync(path.join(host, PLAN))],
    ['every result', (host) => rmSync(path.join(host, 'results'), { recursive: true })],
  ])("passes where Gradle's copy lost %s by itself", async (_what, lose) => {
    expect(await contract(lose)).toMatch(/lost 3 of 10 results/);
  });
});

// review 2 of #259, finding 4: the steps wrote and removed below a link
describe('copiesLostFilesAgain keeps to folders it has looked at', () => {
  it.each<[string, (host: string) => string]>([
    ["the device's folder", (host) => path.dirname(path.dirname(host))],
    ['the folder of the copies', (host) => path.dirname(path.dirname(path.dirname(host)))],
    ["the run's folder", (host) => host],
  ])('refuses where %s is a link, and touches nothing behind it', async (_what, linked) => {
    const elsewhere = tempDir('izzy-ds-elsewhere-');
    const behind = path.join(elsewhere, 'theirs');
    let was: string[] = [];
    await expect(contract((host) => {
      const link = linked(host);
      cpSync(link, behind, { recursive: true });
      rmSync(link, { recursive: true });
      symlinkSync(behind, link);
      was = readdirSync(behind, { recursive: true }).map(String).sort();
    })).rejects.toThrow(/is a link/);
    expect(readdirSync(behind, { recursive: true }).map(String).sort()).toEqual(was);
  });

  it("removes no other folder that took the place of the run's", async () => {
    let theirs = '';
    await expect(contract(() => undefined, (host) => {
      renameSync(host, `${host}-moved`);
      mkdirSync(host);
      theirs = path.join(host, 'theirs.txt');
      writeFileSync(theirs, 'a file of somebody else');
    })).rejects.toThrow(/is not the folder these steps made/);
    expect(existsSync(theirs)).toBe(true);
  });
});

// review 1 of #259, finding 11: 60 s stood for two copies, each of which may take three minutes
it('the limits of the contract test leave each copy the time it may take', () => {
  expect(COLLECT_MS).toBeGreaterThanOrEqual(COPY_AGAIN.totalMs + 2 * CHOOSE_MS);
  expect(LOST_COPIES_MS).toBeGreaterThan(2 * COLLECT_MS);
});
