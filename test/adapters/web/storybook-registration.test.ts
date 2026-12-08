// PR #29 review F06: init copies the izzy-ds Storybook decorator but can't add it to a project's preview safely (a
// preview is the project's own code, in any of Storybook's shapes), so the setup plan names the registration as a next
// step whenever the preview doesn't import it. The project is the web-react fixture (test inputs, see its README.md) with a
// test-input `storybook` package.json in node_modules, as install.test.ts reads Storybook.
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { webInstallSteps } from '../../../src/adapters/web/install.js';
import { decoratorRegistration } from '../../../src/adapters/web/storybook-registration.js';
import { parseConfig } from '../../../src/core/config.js';
import type { PlanStep } from '../../../src/core/seams.js';
import { tempDir } from '../../helpers/temp.js';

const fixture = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-react'));
const config = (packageDir: string) =>
  parseConfig(JSON.stringify({
    version: 1, role: 'home', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' },
    outputs: ['web'], platforms: { web: { level: 'strict', source: [] } }, packageDir,
  }));

function storybookProject(packageDir: string, preview: ((text: string) => string | null) | null): string {
  const root = tempDir('izzy-ds-sb-registration-');
  const dir = packageDir === '.' ? root : path.join(root, packageDir);
  // without the fixture's installed packages: where they are installed (the `web` CI job) the copy took most of this
  // file's time and the first test passed 5 s; the test's own `storybook` package.json below is all it reads from there
  const installed = path.join(fixture, 'node_modules');
  cpSync(fixture, dir, { recursive: true, filter: (src) => src !== installed });
  mkdirSync(path.join(dir, 'node_modules/storybook'), { recursive: true });
  writeFileSync(path.join(dir, 'node_modules/storybook/package.json'), JSON.stringify({ name: 'storybook', version: '10.6.4' }));
  if (preview !== null) {
    const file = path.join(dir, '.storybook/preview.tsx');
    const next = preview(readFileSync(file, 'utf8'));
    if (next === null) rmSync(file);
    else writeFileSync(file, next);
  }
  return root;
}
const nextOf = async (root: string, packageDir: string) => {
  const steps = await webInstallSteps({ root, config: config(packageDir), mode: 'init', packageManager: 'npm', plannedFiles: new Map() });
  return steps.find((s): s is Extract<PlanStep, { kind: 'set-platform-config' }> => s.kind === 'set-platform-config')?.next ?? [];
};
const NEXT = (dir: string) =>
  `In Storybook, ${decoratorRegistration(dir)}. Until it is registered, the rendered checks report each story's unit as an error: ` +
  "a story Storybook didn't put in the brand, appearance, direction and language a unit asks for is never checked under that unit's name.";

describe('the Storybook decorator registration', () => {
  it('plans no next step when the preview imports the decorator (the fixture registers it)', async () => {
    expect(await nextOf(storybookProject('.', null), '.')).toEqual([]);
  });

  it("names the registration when the preview doesn't import the decorator", async () => {
    const root = storybookProject('.', (t) => t.replace("import izzyDsDecorator from './izzy-ds.decorator';\n", '').replace('    izzyDsDecorator,\n', ''));
    expect(await nextOf(root, '.')).toEqual([NEXT('.storybook')]);
  });

  it('names it when the project has no preview file, under packageDir', async () => {
    expect(await nextOf(storybookProject('site', () => null), 'site')).toEqual([NEXT('site/.storybook')]);
  });
});
