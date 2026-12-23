// Writes test/fixtures/izzy-site-copy.json again from the site, and checks nothing: copy-proof.test.ts does that, and
// it never writes. Needed for a new text of the site or a newer COMMIT; then run copy-proof.test.ts with IZZY_SITE.
//   UPDATE_SITE_COPY=1 IZZY_SITE=<checkout> npx vitest run test/examples/copy-proof.update.test.ts
import { it } from 'vitest';
import { EXAMPLE, PLATFORMS } from '../support/example-copy.js';
import { FIXTURE, updateFixture } from '../support/site-copy.js';

it.runIf(process.env.UPDATE_SITE_COPY === '1')('writes the fixture again from the site', () => {
  updateFixture(FIXTURE, Object.values(PLATFORMS).flatMap((list) => list(EXAMPLE)), process.env);
});
