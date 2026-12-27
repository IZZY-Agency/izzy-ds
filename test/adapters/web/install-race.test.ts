// Review 2 of #260: the web install picks a tool's pin and says that one may be missing from the same look at the files, so
// a folder that opens in between gets one of the two. The project is a test input.
import { chmodSync, cpSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { parseConfig } from '../../../src/core/config.js';
import { gapLines } from '../../helpers/gap-lines.js';
import { tempDir } from '../../helpers/temp.js';

const after = vi.hoisted(() => ({ walk: null as null | (() => void) }));
vi.mock('../../../src/core/glob.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/glob.js')>();
  return {
    ...actual,
    walkRepo: async (...args: Parameters<typeof actual.walkRepo>) => {
      const found = await actual.walkRepo(...args);
      after.walk?.();
      return found;
    },
  };
});
const { webInstallSteps } = await import('../../../src/adapters/web/install.js');

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('pins the tool of a folder that opens while the install looks, or says that it may be missing', async () => {
  const root = realpathSync(tempDir('izzy-web-install-race-'));
  cpSync(path.join(import.meta.dirname, '../../fixtures/web-install-astro'), root, { recursive: true });
  const shared = path.join(root, 'src/shared');
  mkdirSync(shared);
  writeFileSync(path.join(shared, 'a.scss'), '/* test input */\n');
  const config = parseConfig(JSON.stringify({
    version: 1, role: 'home', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' }, outputs: ['web'],
    platforms: { web: { level: 'strict', source: ['src/**'] } }, packageDir: '.',
  }));
  const look = async () => {
    const steps = await webInstallSteps({ root, config, mode: 'init', packageManager: 'npm', plannedFiles: new Map() });
    return { pinned: JSON.stringify(steps).includes('postcss-scss'), said: gapLines(steps).some((l) => l.startsWith("src/shared can't be listed (EACCES)")) };
  };
  chmodSync(shared, 0o000);
  after.walk = () => chmodSync(shared, 0o755);
  try {
    const { pinned, said } = await look();
    expect(pinned || said).toBe(true);
  } finally {
    after.walk = null;
    chmodSync(shared, 0o755);
  }
  expect(await look()).toEqual({ pinned: true, said: false });
});
