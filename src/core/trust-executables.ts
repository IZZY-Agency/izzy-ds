import type { Config } from './config.js';

export interface TrustedExecutable {
  path: string; // absolute path of the executable
  expected?: string; // pinned 'sha256:<hex>' when known (cached tool JARs)
}

export type TrustExecutableResolver = (root: string, config: Config) => Promise<TrustedExecutable[]>;

// The fifth registry: Plans 5 and 6 append; Plan 3's trust store and hook read it.
export const trustExecutables: TrustExecutableResolver[] = [];
