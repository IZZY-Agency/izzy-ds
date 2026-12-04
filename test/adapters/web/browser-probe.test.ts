// Issue #32: the Chromium probe answers as the pinned Playwright (1.64.1) does. Playwright reads
// PLAYWRIGHT_BROWSERS_PATH, then npm_config_playwright_browsers_path, then npm_package_config_playwright_browsers_path
// (coreBundle.js getFromENV), resolves a relative one from INIT_CWD (same lookup) or its cwd, and a browser is
// installed only when its executable is there (executablePathOrDie, canAccessFile). The package tree and the browsers
// folders below are test inputs, written here.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { missingChromium, missingChromiumDetail } from '../../../src/adapters/web/rendered/browser.js';
import { tempDir } from '../../helpers/temp.js';
import { headlessShellAt } from './helpers.js';

const put = (root: string, rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const FOLDER = 'chromium_headless_shell-1111';

// A repo (with .izzy-ds/config.json) whose package `dir` has @playwright/test -> playwright -> playwright-core.
function project(dir = '.'): { root: string; pkg: string } {
  const root = realpathSync.native(tempDir('izzy-ds-probe-'));
  put(root, '.izzy-ds/config.json', '{}');
  const at = (rel: string) => (dir === '.' ? rel : `${dir}/${rel}`);
  put(root, at('package.json'), '{"name":"app","version":"1.0.0"}');
  put(root, at('node_modules/@playwright/test/package.json'), '{"name":"@playwright/test","version":"1.64.1","bin":{"playwright":"cli.js"}}');
  put(root, at('node_modules/@playwright/test/cli.js'), '');
  put(root, at('node_modules/playwright/package.json'), '{"name":"playwright","version":"1.64.1"}');
  put(root, at('node_modules/playwright-core/package.json'), '{"name":"playwright-core","version":"1.64.1"}');
  put(root, at('node_modules/playwright-core/browsers.json'), JSON.stringify({ browsers: [{ name: 'chromium-headless-shell', revision: '1111' }] }));
  return { root, pkg: dir === '.' ? root : path.join(root, dir) };
}

describe('missingChromium (#32)', () => {
  it('reads the browsers folder npm configures (npm_config_playwright_browsers_path), as Playwright does', async () => {
    const { pkg } = project();
    const cache = tempDir('izzy-ds-browsers-');
    headlessShellAt(cache, FOLDER);
    expect(await missingChromium(pkg, { npm_config_playwright_browsers_path: cache })).toBeNull();
    expect(await missingChromium(pkg, { npm_package_config_playwright_browsers_path: cache })).toBeNull();
  });

  it('lets PLAYWRIGHT_BROWSERS_PATH win over the npm settings', async () => {
    const { pkg } = project();
    const own = tempDir('izzy-ds-browsers-');
    const npm = tempDir('izzy-ds-browsers-');
    headlessShellAt(npm, FOLDER);
    expect(await missingChromium(pkg, { PLAYWRIGHT_BROWSERS_PATH: own, npm_config_playwright_browsers_path: npm })).toEqual({ folder: FOLDER, root: own });
  });

  it('reports an interrupted install (the revision folder without its executable) as missing', async () => {
    const { pkg } = project();
    const cache = tempDir('izzy-ds-browsers-');
    mkdirSync(path.join(cache, FOLDER));
    expect(await missingChromium(pkg, { PLAYWRIGHT_BROWSERS_PATH: cache })).toEqual({ folder: FOLDER, root: cache });
  });
});

describe('missingChromiumDetail (#32)', () => {
  // PR #47 review W10: the command is always run from the repo root; a browsers folder the pasted command would compute
  // differently (here: a relative one, which the runner resolves from packageDir) is set on it, resolved
  it('with a relative browsers path, sets the folder the runner resolves it to (from packageDir) on the command', async () => {
    const { root, pkg } = project('web');
    const missing = await missingChromium(pkg, { PLAYWRIGHT_BROWSERS_PATH: '.browsers' });
    expect(missing).toEqual({ folder: FOLDER, root: path.join(root, 'web', '.browsers') });
    const detail = await missingChromiumDetail(pkg, missing!, { PLAYWRIGHT_BROWSERS_PATH: '.browsers' });
    expect(detail).toContain(`from the repo root: PLAYWRIGHT_BROWSERS_PATH=${missing!.root} node ./web/node_modules/@playwright/test/cli.js install chromium`);
  });

  it('quotes a path that a shell would split', async () => {
    const { pkg } = project('my web');
    const missing = await missingChromium(pkg, { PLAYWRIGHT_BROWSERS_PATH: '.browsers' });
    const detail = await missingChromiumDetail(pkg, missing!, { PLAYWRIGHT_BROWSERS_PATH: '.browsers' });
    expect(detail).toContain(`from the repo root: PLAYWRIGHT_BROWSERS_PATH=${missing!.root.includes(' ') ? `'${missing!.root}'` : missing!.root} node './my web/node_modules/@playwright/test/cli.js' install chromium`);
  });

  it('with the default cache, keeps the command from the repo root', async () => {
    const { pkg } = project('web');
    const cache = tempDir('izzy-ds-browsers-');
    const missing = (await missingChromium(pkg, { PLAYWRIGHT_BROWSERS_PATH: cache }))!;
    expect(await missingChromiumDetail(pkg, missing, { PLAYWRIGHT_BROWSERS_PATH: cache })).toContain('from the repo root: node ./web/node_modules/@playwright/test/cli.js install chromium');
  });
});
