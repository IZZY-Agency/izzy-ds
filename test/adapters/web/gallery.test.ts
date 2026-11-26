import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { GallerySpec } from '../../../src/adapters/web/options.js';
import { entryUrl, galleryEntries, routeUrl, storybookEntries } from '../../../src/adapters/web/rendered/gallery.js';
import { serveStatic } from '../../../src/adapters/web/rendered/static-server.js';
import type { Running } from '../../../src/adapters/web/rendered/server.js';
import type { RenderConfig } from '../../../src/core/types.js';
import { tempDir } from '../../helpers/temp.js';

const site = path.join(import.meta.dirname, '../../fixtures/web-static/site');
const rtl: RenderConfig = { brand: 'izzy', appearance: 'dark', direction: 'rtl', textSize: 'default', locale: 'en-XA' };

const states: GallerySpec = {
  kind: 'states-route',
  index: '/izzy-ds/states/index.json',
  page: '/{locale}/izzy-ds/states/{component}/{state}/?brand={brand}&theme={appearance}&dir={direction}',
};
const book: GallerySpec = { kind: 'storybook', configDir: '.storybook', staticDir: 'storybook-static' };

let server: Running | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

describe('galleryEntries', () => {
  it('states-route reads the index from the running fixture site', async () => {
    // test input: web-static serves its site/ here through serveStatic (a random port, so the 4391 tests don't clash)
    server = await serveStatic(site);
    expect(await galleryEntries(states, server.url, '/unused')).toEqual([
      { component: 'Button', state: 'default' },
      { component: 'Button', state: 'disabled' },
    ]);
  });

  it('states-route refuses an index of the wrong shape, naming the URL', async () => {
    const dir = tempDir('izzy-gallery-');
    mkdirSync(path.join(dir, 'izzy-ds/states'), { recursive: true });
    writeFileSync(path.join(dir, 'izzy-ds/states/index.json'), JSON.stringify({ v: 2, entries: [] }));
    server = await serveStatic(dir);
    await expect(galleryEntries(states, server.url, '/unused')).rejects.toThrow(/index\.json/);
  });

  it('states-route without a base URL is refused', async () => {
    await expect(galleryEntries(states, null, '/unused')).rejects.toThrow(/base URL/i);
  });

  it('storybook reads <staticDir>/index.json (v5)', async () => {
    const dir = tempDir('izzy-gallery-');
    mkdirSync(path.join(dir, 'storybook-static'));
    // test input: a Storybook v5 index
    writeFileSync(
      path.join(dir, 'storybook-static/index.json'),
      JSON.stringify({ v: 5, entries: { 'components-button--disabled': { id: 'components-button--disabled', title: 'Components/Button', name: 'Disabled', exportName: 'Disabled', type: 'story' } } }),
    );
    expect(await galleryEntries(book, null, dir)).toEqual([{ component: 'Button', state: 'disabled', storyId: 'components-button--disabled' }]);
  });
});

describe('storybookEntries', () => {
  it('maps a story and ignores docs entries', () => {
    const index = {
      v: 5,
      entries: {
        'components-button--disabled': { id: 'components-button--disabled', title: 'Components/Button', exportName: 'Disabled', type: 'story' },
        'components-button--docs': { id: 'components-button--docs', title: 'Components/Button', name: 'Docs', type: 'docs' },
        'components-button--pseudo-long': { id: 'components-button--pseudo-long', title: 'Components/Button', exportName: 'PseudoLong', type: 'story' },
      },
    };
    expect(storybookEntries(index)).toEqual([
      { component: 'Button', state: 'disabled', storyId: 'components-button--disabled' },
      { component: 'Button', state: 'pseudo-long', storyId: 'components-button--pseudo-long' },
    ]);
  });

  it('refuses entries as an array: a v5 index has an object', () => {
    expect(() => storybookEntries({ v: 5, entries: [{ id: 'a--b', title: 'A/B', exportName: 'B', type: 'story' }] })).toThrow(/v: 5/);
  });

  it('refuses another index version', () => {
    expect(() => storybookEntries({ v: 3, stories: {} })).toThrow(/v: 5/);
  });
});

describe('entryUrl', () => {
  it('storybook: the iframe URL with globals', () => {
    expect(entryUrl(book, 'http://127.0.0.1:6006', { component: 'Button', state: 'disabled', storyId: 'components-button--disabled' }, rtl)).toBe(
      'http://127.0.0.1:6006/iframe.html?id=components-button--disabled&viewMode=story&globals=izzyBrand:izzy;izzyTheme:dark;izzyDir:rtl;locale:en-XA',
    );
  });

  it('storybook: an entry without a story id is refused', () => {
    expect(() => entryUrl(book, 'http://127.0.0.1:6006', { component: 'Button', state: 'disabled' }, rtl)).toThrow(/story id/);
  });

  it('states-route: substitutes the page template with encoded parts', () => {
    expect(entryUrl(states, 'http://127.0.0.1:4391', { component: 'Button', state: 'disabled' }, rtl)).toBe(
      'http://127.0.0.1:4391/en-XA/izzy-ds/states/Button/disabled/?brand=izzy&theme=dark&dir=rtl',
    );
    expect(entryUrl(states, 'http://127.0.0.1:4391', { component: 'A b/c', state: 's&t' }, rtl)).toContain('/A%20b%2Fc/s%26t/');
  });
});

describe('routeUrl', () => {
  it('fills {locale} and appends brand, theme and dir', () => {
    expect(routeUrl('/{locale}/list/', 'http://127.0.0.1:4391', rtl)).toBe('http://127.0.0.1:4391/en-XA/list/?brand=izzy&theme=dark&dir=rtl');
  });
  it('appends with & when the template has a query', () => {
    expect(routeUrl('/{locale}/list/?x=1', 'http://127.0.0.1:4391', rtl)).toBe('http://127.0.0.1:4391/en-XA/list/?x=1&brand=izzy&theme=dark&dir=rtl');
  });
});
