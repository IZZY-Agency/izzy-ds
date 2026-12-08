// `izzy-ds web update-screenshots [--tier <pr|nightly>]` (Plan 4 Task 16). The project is test/fixtures/web-static (a test
// input; its README labels each page). The command's wiring is tested with the real config, registry and specs of that
// project and a recording stand-in for the Playwright run (the real run is run-rendered.slow.test.ts's, in the web CI job).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { updateScreenshotsCommand } from '../../src/cli/commands/web.js';
import { buildProgram } from '../../src/cli/program.js';
import { webAdapter } from '../../src/adapters/web/index.js';
import type { Adapter, AdapterContext } from '../../src/core/adapter.js';
import type { CheckUnitResult } from '../../src/core/types.js';
import { loadConfig } from '../../src/core/config.js';
import { printedCli } from '../../src/lifecycle/package.js';
import { STORED_CLI } from '../lifecycle/helpers/printed.js';
import { tempDir } from '../helpers/temp.js';

const root = path.join(import.meta.dirname, '../fixtures/web-static');
const unit = (id: string, outcome: CheckUnitResult['outcome'], detail?: string): CheckUnitResult =>
  ({ unit: id, scope: 'web', stage: 'rendered', outcome, findings: [], ...(detail === undefined ? {} : { detail }) });

async function run(tier: string, platform: NodeJS.Platform, units: CheckUnitResult[] = [], adapters?: readonly Adapter[], at = root) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: { ctx: AdapterContext<unknown>; mode: { update: boolean } }[] = [];
  const code = await updateScreenshotsCommand({
    root: at, tier, platform, out: (s) => void out.push(s), err: (s) => void err.push(s), ...(adapters === undefined ? {} : { adapters }),
    render: async (ctx, mode) => {
      calls.push({ ctx: ctx as AdapterContext<unknown>, mode });
      return units;
    },
  });
  return { code, out: out.join(''), err: err.join(''), calls };
}

describe('izzy-ds web update-screenshots', () => {
  it('is registered under web, with --tier defaulting to pr', () => {
    const web = buildProgram().commands.find((c) => c.name() === 'web');
    expect(web).toBeDefined();
    const sub = web!.commands.find((c) => c.name() === 'update-screenshots');
    expect(sub).toBeDefined();
    const tier = sub!.options.find((o) => o.long === '--tier');
    expect(tier?.defaultValue).toBe('pr');
    expect(web!.helpInformation()).toContain('update-screenshots');
  });

  it('exits 2 off linux, with the message, and runs nothing', async () => {
    for (const platform of ['darwin', 'win32'] as const) {
      const r = await run('pr', platform);
      expect(r.code).toBe(2);
      expect(r.err).toBe('izzy-ds web update-screenshots: screenshots are recorded on linux (the pinned image)\n');
      expect(r.calls).toEqual([]);
    }
  });

  it('refuses a tier that is neither pr nor nightly before it reads anything', async () => {
    const r = await run('edit', 'linux');
    expect(r.code).toBe(2);
    expect(r.err).toBe('izzy-ds web update-screenshots: unknown tier edit; expected pr or nightly\n');
    expect(r.calls).toEqual([]);
  });

  it('runs the rendered stage in update mode with the web entry of the project, every component, at the tier', async () => {
    const r = await run('nightly', 'linux', [
      unit('web:rendered:Button/default@x#screenshot', 'pass'), unit('web:rendered:Button/default@x', 'pass'),
      unit('web:rendered:Button/disabled@x#screenshot', 'pass'), unit('web:rendered:Button/disabled@x', 'pass'),
    ]);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.mode).toEqual({ update: true });
    expect(r.calls[0]!.ctx).toMatchObject({ root, tier: 'nightly', scope: { all: true } });
    expect(r.calls[0]!.ctx.specs.length).toBeGreaterThan(0); // the project's real specs
    expect(r.code).toBe(0);
    expect(r.out).toContain('recorded 2 screenshots ');
    expect(r.out).toContain('.izzy-ds/web/screenshots');
  });

  it('exits 2 and says why when a unit errors or the stage could not run', async () => {
    const errored = await run('pr', 'linux', [unit('web:rendered:setup', 'error', 'the themes manifest is missing; run izzy-ds build')]);
    expect(errored.code).toBe(2);
    expect(errored.err).toContain('web:rendered:setup: the themes manifest is missing; run izzy-ds build');
    const notRun = await run('pr', 'linux', [unit('web:rendered:browser', 'not-run', 'Playwright\'s Chromium is not installed')]);
    expect(notRun.code).toBe(2);
    expect(notRun.err).toContain('web:rendered:browser: Playwright\'s Chromium is not installed');
    expect(notRun.out).not.toContain('recorded');
    // issue #33: the project's build and server are prerequisites too
    for (const id of ['web:rendered:build', 'web:rendered:server']) {
      const r = await run('pr', 'linux', [unit(id, 'error', 'exited with code 3 (test input)')]);
      expect(r.code).toBe(2);
      expect(r.err).toContain(`${id}: exited with code 3 (test input)`);
    }
  });

  // Issue #33, item 3. Invariant: the updater reports a complete recording only when every state of every web spec has
  // a rendered unit, as check's coverage (stateCoverage) asks; a state the gallery doesn't give is named, exit 2.
  it("exits 2 and names a spec state the gallery gave no unit, as check's coverage would", async () => {
    // the fixture's Button spec declares default and disabled; the gallery here gave default only, so runRendered
    // stopped with the coverage unit (uncoveredStates, PR #47 review W04) (test input)
    const r = await run('pr', 'linux', [unit('web:coverage:Button/disabled', 'not-run', 'no rendered unit for this state')]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('web:coverage:Button/disabled: no rendered unit for this state');
    expect(r.out).not.toContain('recorded');
  });

  // Codex review of PR #29, F11: the updater compares the project's tools with compat.json as check does, before
  // anything renders, so a toolchain check refuses never records baselines.
  it('refuses a Playwright that compat.json does not pin, before it renders anything', async () => {
    const unpinned: Adapter = { ...webAdapter, toolVersions: async () => ({ '@playwright/test': '1.65.0' }) } as Adapter; // test input: an upgrade
    const r = await run('pr', 'linux', [unit('web:rendered:Button/default@x#screenshot', 'pass')], [unpinned]);
    expect(r.calls).toEqual([]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('web:compat:@playwright/test: @playwright/test 1.65.0 installed, compat.json requires 1.64.1');
    expect(r.out).not.toContain('recorded');
  });

  // F04: every screenshot unit the run made must have recorded its screenshot; one that failed (a page that never
  // stabilised, a screenshot that couldn't be written) fails the command, named with its finding.
  it('exits 2 when a screenshot unit failed, naming the unit and its finding', async () => {
    const failed: CheckUnitResult = {
      ...unit('web:rendered:Button/hover@x#screenshot', 'fail'),
      findings: [{ rule: 'web/visual-diff', scope: 'web', stage: 'rendered', message: 'Timeout 5000ms exceeded while generating screenshot' }], // test input
    };
    const r = await run('pr', 'linux', [unit('web:rendered:Button/default@x#screenshot', 'pass'), failed]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('web:rendered:Button/hover@x#screenshot: Timeout 5000ms exceeded while generating screenshot');
    expect(r.out).not.toContain('recorded');
  });

  it('exits 2 when a screenshot unit is not-run', async () => {
    const r = await run('pr', 'linux', [unit('web:rendered:Button/default@x#screenshot', 'not-run', 'screenshots compare only on linux (the pinned CI image)')]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('web:rendered:Button/default@x#screenshot: screenshots compare only on linux');
  });

  // pinned2: a unit's detail is stored with izzy-ds in cliCommand's form; this command's terminal output rewrites it for
  // the reader, as check's and build's do (printedTexts), and a spec problem's fix command is printed in that form too
  it('prints a stored izzy-ds command in the reader’s form', async () => {
    const r = await run('pr', 'linux', [unit('web:rendered:setup', 'error', `dist/css/themes.json is missing; run ${STORED_CLI} build`)]);
    const cli = await printedCli(root, (await loadConfig(root)).packageDir, undefined, root);
    expect(r.err).toBe(`izzy-ds web update-screenshots: web:rendered:setup: dist/css/themes.json is missing; run ${cli} build\n`);
  });

  // PR #37 review G06: names the formats this version reads and no command (migrate isn't built)
  it('says which spec formats this version reads, for a spec at a format it does not', async () => {
    const copy = fs.realpathSync.native(tempDir('izzy-ds-web-'));
    fs.cpSync(root, copy, { recursive: true, filter: (src) => !src.includes(`${path.sep}node_modules`) });
    const specs = path.join(copy, 'specs/components');
    const file = fs.readdirSync(specs).find((f) => f.endsWith('.md'))!;
    const text = fs.readFileSync(path.join(specs, file), 'utf8');
    fs.writeFileSync(path.join(specs, file), text.replace(/^spec: izzy-ds\/component@1$/m, 'spec: izzy-ds/component@9')); // test input
    const r = await run('pr', 'linux', [], undefined, copy);
    expect(r.code).toBe(2);
    expect(r.err).toBe(`izzy-ds web update-screenshots: specs/components/${file}: unsupported spec format izzy-ds/component@9; this version of izzy-ds reads izzy-ds/component@1 and izzy-ds/pattern@1\n`);
  });
});
