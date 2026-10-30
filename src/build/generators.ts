import type { Generator } from '../core/seams.js';
import { specIndexGenerator } from '../spec/index-md.js';

// Plans 1-3 register their generators here.
export const generators: Generator[] = [specIndexGenerator];
