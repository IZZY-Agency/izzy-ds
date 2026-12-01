import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { adapters } from '../../../src/adapters/index.js';
import { NotBuiltError, webAdapter } from '../../../src/adapters/web/index.js';
import { webInstallSteps } from '../../../src/adapters/web/install.js';
import { runRendered } from '../../../src/adapters/web/rendered/run-rendered.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { loadRegistry } from '../../../src/core/registry.js';

const fixture = (name: string) => realpathSync(path.join(import.meta.dirname, '../../fixtures', name));
const pkg = JSON.parse(readFileSync(path.join(packageRoot(), 'package.json'), 'utf8')) as {
  exports: Record<string, unknown>; peerDependencies?: Record<string, string>; peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};

async function sourceCtx(): Promise<AdapterContext<WebOptions>> {
  const root = fixture('web-source'); // a test input (see its README.md)
  const config = await loadConfig(root);
  return { root, config, options: webOptionsSchema.parse(config.platforms.web?.options ?? {}), registry: await loadRegistry(root), specs: [], tier: 'pr', scope: { all: true } };
}

describe('webAdapter', () => {
  it('is registered once, for web, on every host', () => {
    expect(adapters.filter((a) => a.platform === 'web')).toEqual([webAdapter]);
    expect(webAdapter.hosts).toBeUndefined();
  });

  it('validates its options with the Task 1 schemas', () => {
    expect(webAdapter.optionsSchema.parse({})).toEqual({ i18n: { catalogs: [], pseudoLocale: null }, rendered: null });
    expect(webAdapter.outputOptionsSchema.parse({})).toEqual({ tailwind: false });
    expect(webAdapter.tokenOutput.platform).toBe('web');
  });

  it('detects a configured or a framework web project, and not a Swift package', async () => {
    expect(await webAdapter.detect(fixture('web-source'))).toBe(true); // .izzy-ds/config.json has platforms.web
    expect(await webAdapter.detect(fixture('web-react'))).toBe(true); // .izzy-ds/config.json has platforms.web too
    expect(await webAdapter.detect(fixture('web-react-eslint8'))).toBe(true); // no config: its package.json lists react
    expect(await webAdapter.detect(fixture('web-detect/none'))).toBe(false); // only Package.swift
  });

  it('runs the source stage, and the rendered stage through runRendered (a project with no rendered options: one setup unit)', async () => {
    const ctx = await sourceCtx();
    const source = await webAdapter.run(ctx, 'source');
    expect(source.some((u) => u.unit === 'web:source:stylelint:src/a.css')).toBe(true);
    const rendered = await webAdapter.run(ctx, 'rendered');
    expect(rendered).toEqual(await runRendered(ctx)); // the same units, not a stand-in for them
    expect(rendered.map((u) => [u.unit, u.outcome])).toEqual([['web:rendered:setup', 'not-run']]);
  }, 60_000);

  it('gives token usage and the import closure', async () => {
    const ctx = await sourceCtx();
    expect(await webAdapter.tokenUsage(ctx, ['src/panel.html'])).toEqual({ 'src/panel.html': ['color.surface.page', 'color.surface.raised'] });
    expect(await webAdapter.dependencies(ctx, ['src/main.scss'])).toEqual({ 'src/main.scss': ['src/_spacing.scss'] });
  });

  it('refuses the adoption scan, which is not built yet, rather than return empty data; the install steps are Task 15\'s', async () => {
    const scan = await webAdapter.scan(fixture('web-source')).catch((e: unknown) => e);
    expect(scan).toBeInstanceOf(NotBuiltError);
    expect(scan).toMatchObject({
      name: 'NotBuiltError',
      message: "the web adoption scan isn't built yet (Plan 4 Task 14); set the project up by hand (https://github.com/IZZY-Agency/izzy-ds/blob/main/docs/guides/web-w1-setup.md)",
    });
    expect(webAdapter.installSteps).toBe(webInstallSteps);
  });
});

describe('the package', () => {
  const EXPORTS = ['./eslint/editor', './stylelint', './stylelint/editor', './web/appearance', './web/rendered', './web/storybook'];

  it('exports only what exists, each as a plain string path', () => {
    expect(Object.keys(pkg.exports).filter((k) => k !== './package.json').sort()).toEqual(EXPORTS);
    for (const value of Object.values(pkg.exports)) expect(typeof value).toBe('string');
  });

  it('resolves every export by package self-reference once built', () => {
    // needs npm run build; the editors load at import, so this runs in a child from the package root
    const specs = EXPORTS.map((e) => `izzy-ds/${e.slice(2)}`);
    const code = `for (const s of ${JSON.stringify(specs)}) await import(s); console.log('imported');`;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: packageRoot(), encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
    expect(res.stdout.trim()).toBe('imported');
    expect(res.status).toBe(0);
  }, 70_000);

  it('peers on the pinned stylelint, Playwright and axe, exactly and optionally, at the versions compat.json pins', () => {
    const tools = (JSON.parse(readFileSync(path.join(packageRoot(), 'compat.json'), 'utf8')) as { tools: Record<string, string> }).tools;
    expect(pkg.peerDependencies).toEqual({ stylelint: tools.stylelint, '@playwright/test': tools['@playwright/test'], '@axe-core/playwright': tools['@axe-core/playwright'] });
    expect(pkg.peerDependenciesMeta).toEqual({ stylelint: { optional: true }, '@playwright/test': { optional: true }, '@axe-core/playwright': { optional: true } });
  });
});
