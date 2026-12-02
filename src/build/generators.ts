import { webPseudoGenerator } from '../adapters/web/pseudo/generator.js';
import type { Generator } from '../core/seams.js';
import { codeownersGenerator } from '../lifecycle/codeowners.js';
import { homeArtifactGenerator } from '../lifecycle/home/artifact.js';
import { specIndexGenerator } from '../spec/index-md.js';
import { tokensGenerator } from '../tokens/generator.js';

// Plans 1-4 register their generators here.
export const generators: Generator[] = [specIndexGenerator, tokensGenerator, webPseudoGenerator, codeownersGenerator, homeArtifactGenerator];
