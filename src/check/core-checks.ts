import type { CoreCheck } from '../core/seams.js';
import { specIntegrityCheck } from '../spec/integrity.js';

// Plans 1-2 register their core checks here.
export const coreChecks: CoreCheck[] = [specIntegrityCheck];
