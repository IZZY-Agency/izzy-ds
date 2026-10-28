import type { Config } from './config.js';

// expected = pinned 'sha256:<hex>' when known (cached tool JARs)
export interface TrustedExecutable {
  path: string;
  expected?: string;
}

export type TrustExecutableResolver = (root: string, config: Config) => Promise<TrustedExecutable[]>;

// The fifth registry: Plans 5 and 6 append; Plan 3's trust store and hook read it.
export const trustExecutables: TrustExecutableResolver[] = [];
