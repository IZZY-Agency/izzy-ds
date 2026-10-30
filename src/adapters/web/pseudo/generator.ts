import type { Generator } from '../../../core/seams.js';
import { pseudoFiles } from './catalogs.js';

// A consumer owns its app catalogs, so its `build` regenerates the pseudo file too. `web/pseudo-locale-stale`
// reports a stale file, so Plan 1's freshness check skips this generator.
export const webPseudoGenerator: Generator = {
  name: 'web-pseudo-locale',
  roles: ['home', 'consumer'],
  checkedElsewhere: true,
  generate: pseudoFiles,
};
