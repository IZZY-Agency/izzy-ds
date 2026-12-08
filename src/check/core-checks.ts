import { freshnessCheck } from '../build/freshness.js';
import { attestationCheck } from './attest-check.js';
import type { CoreCheck } from '../core/seams.js';
import { homeArtifactCheck } from '../lifecycle/home/artifact.js';
import { kitIntegrityCheck } from '../lifecycle/trust/kit-integrity.js';
import { specIntegrityCheck } from '../spec/integrity.js';
import { contrastCheck } from '../tokens/contrast.js';
import { expectedOutputCheck } from '../tokens/expected-output.js';
import { tokenSourceCheck } from '../tokens/source-check.js';

// Plans 1-2 register their core checks here.
export const coreChecks: CoreCheck[] = [specIntegrityCheck, tokenSourceCheck, freshnessCheck, expectedOutputCheck, contrastCheck, homeArtifactCheck, attestationCheck, kitIntegrityCheck];
