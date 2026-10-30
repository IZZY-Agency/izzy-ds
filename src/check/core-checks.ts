import type { CoreCheck } from '../core/seams.js';
import { freshnessCheck } from '../build/freshness.js';
import { specIntegrityCheck } from '../spec/integrity.js';
import { contrastCheck } from '../tokens/contrast.js';
import { tokenSourceCheck } from '../tokens/source-check.js';

// Plans 1-2 register their core checks here.
export const coreChecks: CoreCheck[] = [specIntegrityCheck, contrastCheck, tokenSourceCheck, freshnessCheck];
