// W1 Next.js run (L2): a compat error said what was wrong but not how to fix it. The temp projects and their (empty)
// lockfiles are test inputs.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installHint } from '../../src/check/install-hint.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'izzy-ds-install-hint-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const lockfile = async (rel: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), '');
};

describe('installHint', () => {
  it.each([
    ['package-lock.json', 'npm install --save-dev --save-exact'],
    ['pnpm-lock.yaml', 'pnpm add -D -E'],
    ['yarn.lock', 'yarn add -D -E'],
    ['bun.lock', 'bun add -d -E'],
    ['bun.lockb', 'bun add -d -E'],
  ])('picks the package manager from %s', async (file, add) => {
    await lockfile(file);
    expect(await installHint('web', root, '.', 'stylelint', '17.16.0')).toBe(`; install it in .: ${add} stylelint@17.16.0`);
  });

  it('defaults to npm without a lockfile', async () => {
    expect(await installHint('web', root, '.', '@playwright/test', '1.64.1')).toBe('; install it in .: npm install --save-dev --save-exact @playwright/test@1.64.1');
  });

  it('takes the nearest lockfile from packageDir up to the repo root', async () => {
    await lockfile('package-lock.json');
    expect(await installHint('web', root, 'apps/web', 'stylelint', '17.16.0')).toBe('; install it in apps/web: npm install --save-dev --save-exact stylelint@17.16.0');
    await lockfile('apps/pnpm-lock.yaml');
    expect(await installHint('web', root, 'apps/web', 'stylelint', '17.16.0')).toBe('; install it in apps/web: pnpm add -D -E stylelint@17.16.0');
    await lockfile('apps/web/yarn.lock');
    expect(await installHint('web', root, 'apps/web', 'stylelint', '17.16.0')).toBe('; install it in apps/web: yarn add -D -E stylelint@17.16.0');
  });

  it('gives none for the platforms whose tools are not npm packages', async () => {
    expect(await installHint('ios', root, '.', 'swiftlint', '0.65.1')).toBe('');
    expect(await installHint('android', root, '.', 'detekt', '1.23.8')).toBe('');
  });
});
