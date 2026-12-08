// PR #47 review W08, W09, W10: the Chromium probe and its printed repair compute the browsers folder exactly as the
// pinned playwright-core 1.64.1 does (coreBundle.js computeDefaultCacheDirectory and registryDirectory), from the
// playwright-core the runner really loads, and the repair is pasteable as printed. Every package below is a test input:
// a package.json, a browsers.json naming a made-up revision, and a cli.js that prints what it was given.
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { missingChromium, playwrightInstallCommand, registryDirectory } from '../../../src/adapters/web/rendered/browser.js';
import { tempDir } from '../../helpers/temp.js';
import { headlessShellAt } from './helpers.js';

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}
const core = (dir: string, revision: string) => {
  write(path.join(dir, 'package.json'), JSON.stringify({ name: 'playwright-core', version: '1.64.1' }));
  write(path.join(dir, 'browsers.json'), JSON.stringify({ browsers: [{ name: 'chromium-headless-shell', revision }] }));
};
const testPkg = (dir: string) => {
  write(path.join(dir, 'package.json'), JSON.stringify({ name: '@playwright/test', version: '1.64.1', bin: { playwright: 'cli.js' } }));
  // prints its arguments and the browsers folder it was given (test input)
  write(path.join(dir, 'cli.js'), 'console.log(JSON.stringify({ args: process.argv.slice(2), browsers: process.env.PLAYWRIGHT_BROWSERS_PATH ?? null }));\n');
};
// a repo whose app at `app` has a flat install of @playwright/test -> playwright -> playwright-core (revision `rev`)
function flatRepo(app: string, rev = '1111'): { repo: string; dir: string } {
  const repo = realpathSync(tempDir('izzy-ds-pw-'));
  write(path.join(repo, '.izzy-ds/config.json'), '{}\n');
  const dir = path.join(repo, app);
  testPkg(path.join(dir, 'node_modules/@playwright/test'));
  write(path.join(dir, 'node_modules/playwright/package.json'), JSON.stringify({ name: 'playwright', version: '1.64.1' }));
  core(path.join(dir, 'node_modules/playwright-core'), rev);
  return { repo, dir };
}

describe('registryDirectory, as coreBundle.js computes it (W08)', () => {
  const home = os.homedir();
  it('takes the home cache when XDG_CACHE_HOME or LOCALAPPDATA is empty, as its `||` does', () => {
    expect(registryDirectory({ XDG_CACHE_HOME: '' }, '/w', '/c', 'linux')).toBe(path.join(home, '.cache', 'ms-playwright'));
    expect(registryDirectory({ LOCALAPPDATA: '' }, '/w', '/c', 'win32')).toBe(path.join(home, 'AppData', 'Local', 'ms-playwright'));
  });
  it('resolves a relative default cache and a relative INIT_CWD from the runner\'s cwd', () => {
    expect(registryDirectory({ XDG_CACHE_HOME: 'rel' }, '/w/app', '/c', 'linux')).toBe(path.resolve('/w/app', 'rel', 'ms-playwright'));
    expect(registryDirectory({ PLAYWRIGHT_BROWSERS_PATH: 'b', INIT_CWD: 'sub' }, '/w/app', '/c', 'linux')).toBe(path.resolve('/w/app/sub/b'));
    expect(registryDirectory({ PLAYWRIGHT_BROWSERS_PATH: 'b', INIT_CWD: '' }, '/w/app', '/c', 'linux')).toBe(path.resolve('/w/app/b'));
  });
  it('a relative INIT_CWD reaches the probe: the browser installed where the runner looks is found', async () => {
    const { dir } = flatRepo('app');
    headlessShellAt(path.join(dir, 'sub', '.browsers'), 'chromium_headless_shell-1111');
    expect(await missingChromium(dir, { PLAYWRIGHT_BROWSERS_PATH: '.browsers', INIT_CWD: 'sub' })).toBeNull();
  });
});

describe("the runner's own playwright-core in a pnpm isolated install (W09)", () => {
  it('is found through the real store folders, not a different copy at the public node_modules', async () => {
    const repo = realpathSync(tempDir('izzy-ds-pnpm-'));
    write(path.join(repo, '.izzy-ds/config.json'), '{}\n');
    const store = path.join(repo, 'node_modules/.pnpm');
    testPkg(path.join(store, '@playwright+test@1.64.1/node_modules/@playwright/test'));
    write(path.join(store, 'playwright@1.64.1/node_modules/playwright/package.json'), JSON.stringify({ name: 'playwright', version: '1.64.1' }));
    core(path.join(store, 'playwright-core@1.64.1/node_modules/playwright-core'), '1111');
    symlinkSync(path.join(store, 'playwright@1.64.1/node_modules/playwright'), path.join(store, '@playwright+test@1.64.1/node_modules/playwright'), 'dir');
    symlinkSync(path.join(store, 'playwright-core@1.64.1/node_modules/playwright-core'), path.join(store, 'playwright@1.64.1/node_modules/playwright-core'), 'dir');
    mkdirSync(path.join(repo, 'node_modules/@playwright'), { recursive: true });
    symlinkSync(path.join(store, '@playwright+test@1.64.1/node_modules/@playwright/test'), path.join(repo, 'node_modules/@playwright/test'), 'dir');
    core(path.join(repo, 'node_modules/playwright-core'), '2222'); // another dependency's copy, hoisted to the public folder
    const browsers = tempDir('izzy-ds-browsers-');
    headlessShellAt(browsers, 'chromium_headless_shell-1111');
    expect(await missingChromium(repo, { PLAYWRIGHT_BROWSERS_PATH: browsers })).toBeNull();
  });
});

describe('the printed repair (W10)', () => {
  it('carries the browsers folder npm gave only the script, resolved, so the pasted command installs where the runner looks', async () => {
    const { repo, dir } = flatRepo('my app');
    const got = (await playwrightInstallCommand(dir, { npm_package_config_playwright_browsers_path: '.browsers' }, 'posix'))!;
    expect(got.from).toBe('the repo root');
    const out = JSON.parse(execFileSync('/bin/sh', ['-c', got.command], { cwd: repo, env: { PATH: process.env.PATH }, encoding: 'utf8' })) as { args: string[]; browsers: string };
    expect(out).toEqual({ args: ['install', 'chromium'], browsers: path.join(dir, '.browsers') });
    expect((await playwrightInstallCommand(dir, { npm_package_config_playwright_browsers_path: '.browsers' }, 'powershell'))!.command)
      .toBe(`$env:PLAYWRIGHT_BROWSERS_PATH='${path.join(dir, '.browsers')}'; node './my app/node_modules/@playwright/test/cli.js' install chromium`);
  });

  it('runs a package folder named -my web as the script, never as a Node option', async () => {
    const { repo, dir } = flatRepo('-my web');
    const browsers = tempDir('izzy-ds-browsers-');
    const env = { PLAYWRIGHT_BROWSERS_PATH: browsers };
    const got = (await playwrightInstallCommand(dir, env, 'posix'))!;
    expect(got.command).toBe("node './-my web/node_modules/@playwright/test/cli.js' install chromium"); // the shell already has the folder
    const out = JSON.parse(execFileSync('/bin/sh', ['-c', got.command], { cwd: repo, env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' })) as { args: string[] };
    expect(out.args).toEqual(['install', 'chromium']);
    expect((await playwrightInstallCommand(dir, env, 'powershell'))!.command).toBe("node './-my web/node_modules/@playwright/test/cli.js' install chromium");
  });
});
