// Codex review of PR #29, F10: the screenshot repair command a rendered finding prints keeps the run's tier and the
// project it checked. test/fixtures/web-static is a test input (its README labels it); nothing here renders.
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { screenshotUpdateCommand, unitResults } from '../../../src/adapters/web/rendered/run-rendered.js';
import type { RenderUnit } from '../../../src/adapters/web/rendered/plan-file.js';
import { tempDir } from '../../helpers/temp.js';

const root = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-static'));

describe('screenshotUpdateCommand', () => {
  it('names the nightly tier, so the nightly-only screenshots are recorded', async () => {
    const cmd = await screenshotUpdateCommand(root, '.', 'nightly', root);
    expect(cmd).toMatch(/ web update-screenshots --tier nightly$/);
  });

  it('leaves the tier out at pr, the command default', async () => {
    expect(await screenshotUpdateCommand(root, '.', 'pr', root)).toMatch(/ web update-screenshots$/);
  });

  it('names the checked project with --root when the shell is in another folder', async () => {
    const elsewhere = realpathSync(tempDir('izzy-f10-'));
    const cmd = await screenshotUpdateCommand(root, '.', 'pr', elsewhere);
    expect(cmd).toContain(` --root ${root} web update-screenshots`);
  });

  it('needs no --root from the project folder itself', async () => {
    expect(await screenshotUpdateCommand(root, '.', 'pr', root)).not.toContain('--root');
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
