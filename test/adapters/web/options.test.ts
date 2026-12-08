import { describe, expect, it } from 'vitest';
import {
  pseudoLocaleOf, webOptionsSchema, webOutputOptionsSchema, type WebOptions,
} from '../../../src/adapters/web/options.js';
import type { Config } from '../../../src/core/config.js';

// Test inputs: literal option objects, not real project settings.
const issuesOf = (schema: typeof webOptionsSchema | typeof webOutputOptionsSchema, input: unknown): string[] => {
  const r = schema.safeParse(input);
  if (r.success) return [];
  return r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};
const states = { kind: 'states-route', index: '/states', page: '/states/{component}/{state}' } as const;
const rendered = (over: Record<string, unknown> = {}) => ({
  build: null, serve: ['npm', 'run', 'dev'], baseUrl: 'http://localhost:4321', gallery: states, routes: [], ...over,
});

describe('webOptionsSchema', () => {
  it('takes optional preprocessor load paths, repo-relative POSIX (Task 4)', () => {
    expect(webOptionsSchema.parse({ preprocessor: { loadPaths: ['vendor', 'node_modules'] } }).preprocessor).toEqual({ loadPaths: ['vendor', 'node_modules'], prepend: [], timeoutSeconds: 60 });
    expect(webOptionsSchema.parse({}).preprocessor).toBeUndefined();
    expect(() => webOptionsSchema.parse({ preprocessor: { loadPaths: ['../outside'] } })).toThrow();
    expect(() => webOptionsSchema.parse({ preprocessor: { loadPaths: ['/abs'] } })).toThrow();
  });

  it('takes preprocessor.timeoutSeconds, a whole number of seconds from 1 to 600, default 60 (PR #13 row 10)', () => {
    const timeout = (t: unknown) => webOptionsSchema.parse({ preprocessor: { timeoutSeconds: t } }).preprocessor?.timeoutSeconds;
    expect(webOptionsSchema.parse({ preprocessor: {} }).preprocessor?.timeoutSeconds).toBe(60);
    expect(timeout(1)).toBe(1);
    expect(timeout(600)).toBe(600);
    for (const bad of [0, 601, 1.5, -1, '60', null]) {
      expect(issuesOf(webOptionsSchema, { preprocessor: { timeoutSeconds: bad } }).map((i) => i.split(':')[0])).toEqual(['preprocessor.timeoutSeconds']);
    }
  });

  it('parses {} to the defaults', () => {
    expect(webOptionsSchema.parse({})).toEqual({ i18n: { catalogs: [], pseudoLocale: null }, rendered: null });
  });

  it('defaults the rendered fields', () => {
    const o = webOptionsSchema.parse({ rendered: rendered() }) as WebOptions;
    expect(o.rendered).toMatchObject({ build: null, startTimeoutMs: 120000, routes: [] });
  });

  it('accepts localhost and 127.0.0.1 base URLs', () => {
    expect(issuesOf(webOptionsSchema, { rendered: rendered({ baseUrl: 'http://127.0.0.1:8080' }) })).toEqual([]);
  });

  // PR #47 review W03: a port outside 1-65535 is refused by the schema, so no server is ever started for it
  it('rejects a baseUrl whose port is outside 1-65535', () => {
    for (const bad of ['http://127.0.0.1:99999', 'http://localhost:0', 'http://127.0.0.1:65536']) {
      const issues = issuesOf(webOptionsSchema, { rendered: rendered({ baseUrl: bad }) });
      expect([bad, issues.some((i) => i.startsWith('rendered.baseUrl'))]).toEqual([bad, true]);
    }
    expect(issuesOf(webOptionsSchema, { rendered: rendered({ baseUrl: 'http://127.0.0.1:65535' }) })).toEqual([]);
  });

  it('rejects an external baseUrl, naming the field', () => {
    const issues = issuesOf(webOptionsSchema, { rendered: rendered({ baseUrl: 'https://example.com' }) });
    expect(issues.some((i) => i.startsWith('rendered.baseUrl'))).toBe(true);
  });

  it('rejects a catalog path without {locale}, naming the field', () => {
    const issues = issuesOf(webOptionsSchema, { i18n: { catalogs: [{ path: 'src/i18n/en.json' }] } });
    expect(issues.some((i) => i.startsWith('i18n.catalogs.0.path'))).toBe(true);
  });

  it('rejects a catalog path with .., naming the field', () => {
    const issues = issuesOf(webOptionsSchema, { i18n: { catalogs: [{ path: '../x/{locale}.json' }] } });
    expect(issues.some((i) => i.startsWith('i18n.catalogs.0.path'))).toBe(true);
  });

  it('defaults a catalog keep list to []', () => {
    const o = webOptionsSchema.parse({ i18n: { catalogs: [{ path: 'src/i18n/{locale}.json' }] } });
    expect(o.i18n.catalogs).toEqual([{ path: 'src/i18n/{locale}.json', keep: [] }]);
  });

  it('rejects serve: [] under states-route, naming the field', () => {
    const issues = issuesOf(webOptionsSchema, { rendered: rendered({ serve: [] }) });
    expect(issues.some((i) => i.startsWith('rendered.serve'))).toBe(true);
  });

  it('rejects baseUrl: null under states-route, naming the field', () => {
    const issues = issuesOf(webOptionsSchema, { rendered: rendered({ baseUrl: null }) });
    expect(issues.some((i) => i.startsWith('rendered.baseUrl'))).toBe(true);
  });

  it('accepts a storybook gallery without serve or baseUrl', () => {
    const g = { kind: 'storybook', configDir: '.storybook', staticDir: 'storybook-static' };
    expect(issuesOf(webOptionsSchema, { rendered: rendered({ gallery: g, serve: null, baseUrl: null }) })).toEqual([]);
  });

  it('rejects a baseUrl under a storybook gallery, naming the field', () => {
    const g = { kind: 'storybook', configDir: '.storybook', staticDir: 'storybook-static' };
    const issues = issuesOf(webOptionsSchema, { rendered: rendered({ gallery: g, serve: null, baseUrl: 'http://localhost:6006' }) });
    expect(issues.some((i) => i.startsWith('rendered.baseUrl'))).toBe(true);
  });

  it('rejects a storybook directory with .., naming the field', () => {
    const g = { kind: 'storybook', configDir: '../.storybook', staticDir: 'storybook-static' };
    const issues = issuesOf(webOptionsSchema, { rendered: rendered({ gallery: g, serve: null, baseUrl: null }) });
    expect(issues.some((i) => i.startsWith('rendered.gallery.configDir'))).toBe(true);
  });

  // Plan 4 Task 22
  it('accepts a tailwindEntry stylesheet and class helper names, and still parses {} to the defaults', () => {
    expect(webOptionsSchema.parse({ tailwindEntry: 'src/app/globals.css', classHelpers: ['sx', '$cls', '_cx'] })).toMatchObject({
      tailwindEntry: 'src/app/globals.css',
      classHelpers: ['sx', '$cls', '_cx'],
    });
    expect(webOptionsSchema.parse({})).toEqual({ i18n: { catalogs: [], pseudoLocale: null }, rendered: null });
  });

  it.each([['../x.css'], ['/x.css'], ['src/a.scss'], ['src\\a.css']])('rejects the tailwindEntry %s, naming the field', (entry) => {
    expect(issuesOf(webOptionsSchema, { tailwindEntry: entry })[0]).toMatch(/^tailwindEntry:/);
  });

  it.each([['my-cn'], ['1cn'], ['']])('rejects the class helper %j, naming the field', (name) => {
    expect(issuesOf(webOptionsSchema, { classHelpers: [name] })[0]).toMatch(/^classHelpers\.0:/);
  });

  it.each(['packageDir', 'tailwind'])('rejects the moved key %s, naming it', (key) => {
    const issues = issuesOf(webOptionsSchema, { [key]: key === 'tailwind' ? true : '.' });
    expect(issues.join('\n')).toContain(key);
  });
});

describe('webOutputOptionsSchema', () => {
  it('parses {} to tailwind: false', () => {
    expect(webOutputOptionsSchema.parse({})).toEqual({ tailwind: false });
  });

  it('rejects a non-boolean tailwind, naming the field', () => {
    expect(issuesOf(webOutputOptionsSchema, { tailwind: 'yes' })[0]).toMatch(/^tailwind:/);
  });

  it('rejects an unknown key, naming it', () => {
    expect(issuesOf(webOutputOptionsSchema, { tailwnd: true }).join('\n')).toContain('tailwnd');
  });
});

describe('pseudoLocaleOf', () => {
  const config = { sourceLocale: 'en-GB' } as Config;
  it('derives ${language}-XA when pseudoLocale is null', () => {
    expect(pseudoLocaleOf(webOptionsSchema.parse({}), config)).toBe('en-XA');
  });
  it('uses an explicit pseudoLocale', () => {
    expect(pseudoLocaleOf(webOptionsSchema.parse({ i18n: { pseudoLocale: 'qps-ploc' } }), config)).toBe('qps-ploc');
  });
});
