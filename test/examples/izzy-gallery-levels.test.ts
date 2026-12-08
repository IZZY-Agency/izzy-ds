// PR #76 review 1, E07: a gallery fixture renders its component at the heading level the screen that uses it renders,
// so the states the check sees (axe, screenshots) are the screens' states. Read from the example's source.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { packageRoot } from '../../src/core/package-root.js';

const web = path.join(packageRoot(), 'examples/izzy/web/src');
const levels = (file: string, component: string) =>
  [...readFileSync(path.join(web, file), 'utf8').matchAll(new RegExp(`<${component}\\b[^>]*?\\blevel=\\{(\\d)\\}`, 'gs'))].map((m) => Number(m[1]));

describe('the example gallery uses the screens heading levels', () => {
  it.each([
    ['Card', 'pages/[locale]/services/index.astro'],
    ['EmptyState', 'pages/[locale]/404.astro'],
  ])('%s, as %s renders it', (component, screen) => {
    const onScreen = levels(screen, component);
    expect(onScreen).toHaveLength(1);
    expect(levels(`izzy-ds/gallery/${component}.astro`, component)).toEqual(onScreen);
  });
});
