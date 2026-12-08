import { tokenSourceResolver } from '../tokens/resolve.js';
import type { Config } from './config.js';
import type { ResolvedSet } from './seams.js';

export type TokenResolver = (root: string, config: Config) => Promise<ResolvedSet>;

// Plan 1 lists exactly one resolver; Plan 2's attestations read resolved token values through it.
export const tokenResolvers: TokenResolver[] = [tokenSourceResolver];
