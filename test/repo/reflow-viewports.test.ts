// The rendered cache holds results of the reflow check, and its digest doesn't name the viewports they were measured at:
// the cache's format number is the revision of what the stage measures (PR #271 review, ruling 17).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { REFLOW_VIEWPORTS } from '../../src/adapters/web/rendered/matrix.js';
import { packageRoot } from '../../src/core/package-root.js';

it('the reflow viewports and the cache format change together', () => {
  const format = /^const CACHE_FORMAT = (\d+);$/m.exec(readFileSync(path.join(packageRoot(), 'src/check/cache.ts'), 'utf8'))?.[1];
  expect(
    { ...REFLOW_VIEWPORTS, format: Number(format) },
    'a changed viewport needs a higher CACHE_FORMAT in src/check/cache.ts, or a pass measured at the old one is reused; a higher format for another reason is only noted here',
  ).toEqual({ narrow: { width: 320, height: 256, deviceScaleFactor: 1 }, wide: { width: 1280, height: 800, deviceScaleFactor: 1 }, format: 6 });
});
