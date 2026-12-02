// Codex review of PR #29, F10: the screenshot repair command a rendered finding prints keeps the run's tier and the
// project it checked. test/fixtures/web-static is a test input (its README labels it); nothing here renders.
import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { screenshotUpdateCommand, unitResults } from '../../../src/adapters/web/rendered/run-rendered.js';
import type { RenderUnit } from '../../../src/adapters/web/rendered/plan-file.js';
import { cliCommand, kitVersion, printedCli, printedTexts } from '../../../src/lifecycle/package.js';
import { installKit } from '../../lifecycle/helpers/install-kit.js';
import { STORED_CLI } from '../../lifecycle/helpers/printed.js';
import { tempDir } from '../../helpers/temp.js';

const root = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-static'));

// pinned2: the command is stored in the report (cliCommand's form, no checkout path: the same project at two paths, or
// checked from any folder, stores the same bytes); the terminal names the reader's form through printedTexts, the one
// helper check, build and apply print with, so a local launcher is never paired with a --root it can't reach.
describe('screenshotUpdateCommand', () => {
  it('names the nightly tier, so the nightly-only screenshots are recorded', () => {
    expect(screenshotUpdateCommand(STORED_CLI, 'nightly')).toBe(`${STORED_CLI} web update-screenshots --tier nightly`);
  });

  it('leaves the tier out at pr, the command default', () => {
    expect(screenshotUpdateCommand(STORED_CLI, 'pr')).toBe(`${STORED_CLI} web update-screenshots`);
  });

  it('stores no checkout path: the same bytes for the project at two paths, from any folder', async () => {
    const a = realpathSync(tempDir('izzy-f10-a-'));
    const b = realpathSync(tempDir('izzy-f10-b-'));
    for (const at of [a, b]) fs.cpSync(root, at, { recursive: true, filter: (src) => !src.includes(`${path.sep}node_modules`) });
    const stored = await Promise.all([a, b].map(async (at) => screenshotUpdateCommand(await cliCommand(at, '.'), 'pr')));
    expect(stored[0]).toBe(stored[1]);
    expect(stored[0]).not.toContain(a);
    expect(stored[0]).not.toContain('--root');
  });

  it('prints the reader’s form: the project named with --root from another folder, nothing extra from the project', async () => {
    const elsewhere = realpathSync(tempDir('izzy-f10-'));
    // as the findings name it: after `run ` (the seam rewrites only a stored command there, PR #37 review G08)
    const stored = `run ${screenshotUpdateCommand(await cliCommand(root, '.'), 'nightly')}`;
    const away = (await printedTexts(root, '.', undefined, elsewhere))(stored);
    expect(away).toBe(`run ${await printedCli(root, '.', undefined, elsewhere)} web update-screenshots --tier nightly`);
    expect(away).toContain(` --root ${root} web update-screenshots`);
    const home = (await printedTexts(root, '.', undefined, root))(stored);
    expect(home).toBe(`run ${await printedCli(root, '.', undefined, root)} web update-screenshots --tier nightly`);
  });

  it('with the kit installed, prints the launcher by its absolute path with --root from another folder', async () => {
    const at = realpathSync(tempDir('izzy-f10-inst-'));
    installKit(at, kitVersion());
    const stored = screenshotUpdateCommand(await cliCommand(at, '.'), 'pr');
    expect(stored).toBe('./node_modules/.bin/izzy-ds web update-screenshots');
    const elsewhere = realpathSync(tempDir('izzy-f10-'));
    const away = (await printedTexts(at, '.', undefined, elsewhere))(`run ${stored}`);
    expect(away).toBe(`run ${path.join(at, 'node_modules/.bin/izzy-ds')} --root ${at} web update-screenshots`);
  });
});

describe('unitResults prints the command it is given', () => {
  const u: RenderUnit = {
    id: 'web:rendered:Button/default@fx/dark/ltr/default/en', component: 'Button', state: 'default',
    config: { brand: 'fx', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' }, url: 'http://127.0.0.1:4391/',
    checks: ['visual'], forcedColors: false, screenshot: 'Button-default', // test input
  };
  it('in the missing and the diff finding', () => {
    const cmd = 'npx izzy-ds@0.0.0 --root /x web update-screenshots --tier nightly'; // test input
    const missing = unitResults(u, { id: u.id, visual: { status: 'missing' } }, undefined, true, cmd);
    const diff = unitResults(u, { id: u.id, visual: { status: 'diff' } }, undefined, true, cmd);
    expect(missing[0]!.findings[0]!.message).toContain(`run ${cmd} on linux`);
    expect(diff[0]!.findings[0]!.message).toContain(`run ${cmd}`);
  });
});
