// PR #29 review F26: the way up from a source-only web install (a React/Vite app with nothing to render component
// states with, set up at baseline with the web:rendered:setup gap) works when it is followed literally. The test follows
// the note's Storybook path step by step: Storybook installed (a test-input `storybook` package.json, as install.test.ts
// reads Storybook, and the web-react fixture's .storybook folder), `init --scaffold` planned again (webInstallSteps on the
// config the first run wrote, as setup's re-run plans it) and its config patch applied, then the raise to strict, which
// removes the gap. The projects are the web-install-react and web-react fixtures (test inputs, see their README.md).
import { cpSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { webInstallSteps } from '../../../src/adapters/web/install.js';
import { webOptionsSchema } from '../../../src/adapters/web/options.js';
import { changedText } from '../../../src/lifecycle/adopt/levels.js';
import { parseConfig, type Config } from '../../../src/core/config.js';
import type { PlanStep } from '../../../src/core/seams.js';
import { excusePlatformUnits, mergePlatformPatch } from '../../../src/lifecycle/plan/platform-patch.js';
import { tempDir } from '../../helpers/temp.js';

const fixture = (name: string) => realpathSync(path.join(import.meta.dirname, '../../fixtures', name));
const FIRST = JSON.stringify({
  version: 1, role: 'home', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' },
  outputs: ['web'], platforms: { web: { level: 'strict', source: ['src/**/*.{css,tsx}'] } }, packageDir: '.',
}, null, 2);
const patchOf = (steps: PlanStep[]) => steps.find((s): s is Extract<PlanStep, { kind: 'set-platform-config' }> => s.kind === 'set-platform-config')!;
const plan = (root: string, text: string) => webInstallSteps({ root, config: parseConfig(text), mode: 'init', packageManager: 'npm', plannedFiles: new Map() });

describe('the way up from a source-only web install', () => {
  it('tells the reader to run init --scaffold again and apply it before removing the gap', async () => {
    const root = tempDir('izzy-ds-way-up-');
    cpSync(fixture('web-install-react'), root, { recursive: true });
    const first = patchOf(await plan(root, FIRST));
    const [uncovered] = first.uncovered ?? [];
    expect(uncovered?.unit).toBe('web:rendered:setup');
    // the note stops where setup takes over: it adds the commands with the launcher the reader has (review 1 B12, review 2
    // C08); the reason stored in the config names the subcommands in words, since no launcher is known there
    const upTo = ['add Storybook'];
    const order = ['add Storybook', 'run the init subcommand again with --scaffold and the flags you gave it', 'apply', 'run the check subcommand over the whole repository', 'adopt subcommand', '--level web=strict --reason', 'removes this gap', '"strict"'];
    for (const [text, steps] of [[uncovered!.note, upTo], [uncovered!.reason, order]] as const) {
      const at = steps.map((step) => text.indexOf(step));
      expect(at.every((i) => i >= 0), `${text}\n\nmissing: ${steps.filter((_s, i) => at[i]! < 0).join(' | ')}`).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    }
  });

  // issue #97 finding 4: adopt plans the same gap, so its stored reason names the command that set the project up
  it.each([
    ['home', '--import'],
    ['consumer', '--home'],
  ] as const)('in an adopted %s, names the adopt subcommand with %s, never init', async (role, flag) => {
    const root = tempDir('izzy-ds-way-up-');
    cpSync(fixture('web-install-react'), root, { recursive: true });
    const config = JSON.parse(FIRST) as Record<string, unknown>;
    if (role === 'consumer') {
      // test input: a consumer's home pin (not a real repository)
      Object.assign(config, { role, outputs: [], home: { url: 'https://example.com/home.git', ref: 'main', commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` } });
    }
    const steps = await webInstallSteps({ root, config: parseConfig(JSON.stringify(config)), mode: 'adopt', packageManager: 'npm', plannedFiles: new Map() });
    const [uncovered] = patchOf(steps).uncovered ?? [];
    expect(uncovered?.unit).toBe('web:rendered:setup');
    expect(uncovered!.reason).not.toContain('init');
    const order = ['add Storybook', `run the adopt subcommand again with ${flag} and the flags you gave it`, 'apply', 'once web is at level baseline', 'run the check subcommand over the whole repository', '--level web=strict --reason', 'removes this gap', '"strict"'];
    const at = order.map((step) => uncovered!.reason.indexOf(step));
    expect(at.every((i) => i >= 0), `${uncovered!.reason}\n\nmissing: ${order.filter((_s, i) => at[i]! < 0).join(' | ')}`).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('leads, followed literally on the Storybook path, to rendered options and a strict config with no gap', async () => {
    const root = tempDir('izzy-ds-way-up-');
    cpSync(fixture('web-install-react'), root, { recursive: true });
    // init's first run: the config it writes (patch merged, baseline with the gap)
    const first = patchOf(await plan(root, FIRST));
    let config = excusePlatformUnits(mergePlatformPatch(FIRST, 'web', first.patch), 'web', first.uncovered!);
    expect(webOptionsSchema.parse(parseConfig(config).platforms.web!.options).rendered).toBeNull();
    // "add Storybook": installed, with its config folder
    mkdirSync(path.join(root, 'node_modules/storybook'), { recursive: true });
    writeFileSync(path.join(root, 'node_modules/storybook/package.json'), JSON.stringify({ name: 'storybook', version: '10.6.4' }));
    cpSync(path.join(fixture('web-react'), '.storybook'), path.join(root, '.storybook'), { recursive: true });
    // "run init --scaffold again … and apply its plan"
    const again = await plan(root, config);
    const rerun = patchOf(again);
    expect(rerun.uncovered).toBeUndefined();
    config = mergePlatformPatch(config, 'web', rerun.patch);
    expect(again.some((s) => s.kind === 'create' && s.path === '.storybook/izzy-ds.decorator.tsx')).toBe(true);
    // the rendered tools are pinned in package.json, then installed (PR #29 review F01)
    const pins = again.find((s): s is Extract<PlanStep, { kind: 'integrate' }> => s.kind === 'integrate' && s.path.endsWith('package.json'))!;
    expect(Object.keys((JSON.parse(pins.after) as { devDependencies: Record<string, string> }).devDependencies)).toContain('@playwright/test');
    expect(again.some((s) => s.kind === 'run' && s.command.at(-1) === 'install')).toBe(true);
    // "plan the raise … applying that plan removes this gap and sets strict": the edit the raise's plan makes (its
    // readiness gate is test/lifecycle/baseline.test.ts's)
    const entry = { scope: 'web' as const, from: 'baseline' as const, to: 'strict' as const, reason: 'Ana: the gallery renders', date: '2026-10-26' };
    const parsed = parseConfig(changedText(config, 'web', 'strict', entry, true));
    expect(parsed.platforms.web).toMatchObject({ level: 'strict', gaps: [] });
    expect(webOptionsSchema.parse(parsed.platforms.web!.options).rendered?.gallery.kind).toBe('storybook');
  });
});
