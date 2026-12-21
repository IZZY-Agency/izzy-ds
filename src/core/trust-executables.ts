import { androidTrustExecutables } from '../adapters/android/trust.js';
import { iosTrustExecutables } from '../adapters/ios/trust.js';
import type { Config } from './config.js';

export interface TrustedExecutable {
  path: string; // absolute path of the executable
  expected?: string; // pinned 'sha256:<hex>' when known (cached tool JARs)
  // For display only: the program a launch of the edit tier runs (a JDK's java, a detekt CLI JAR, SwiftLint, the Swift
  // checker), not a file that program reads. `trust`, `trust --status` and `doctor` keep it on its own line when they
  // group a folder's files (src/lifecycle/trust/group.ts). Never recorded, never digested apart, never compared: a
  // resolver that sets it on nothing behaves as before. A path no resolver names any more can't carry it.
  starts?: true;
}

/**
 * A resolver names what one of the project's native launches would run, so the trust store can hold the repository to
 * it. Its contract (review 1 of PR #67, T04): it returns *every* file the launch reads, not only the binary: a wrapper
 * script's helpers, the interpreter or runtime it starts, a runtime config it loads, each by its absolute path. The trust
 * snapshot records each by its digest and by the real path it resolves to, so an edited helper or a link moved to an
 * identical file elsewhere is a difference. A launch whose inputs a resolver can't list completely must not be offered
 * at all (no resolver returns part of a launch). Which files a real launcher reads is Plans 5 and 6's to state.
 * A runtime the launch finds through the developer's environment (JAVA_HOME, a PATH lookup) is the machine's own, not
 * something the repository names, and a resolver does not list it: the record exists to hold the repository to what it
 * names.
 * `pkgRoot` is the izzy-ds package the trust store resolved and hashes (the project's installed copy, or the one it was
 * given): a resolver uses it for every file of the izzy-ds package it names, never the running CLI's own package, so
 * one snapshot never mixes two installations (review codex-1 R06).
 */
export type TrustExecutableResolver = (root: string, config: Config, pkgRoot: string) => Promise<TrustedExecutable[]>;

// The fifth registry: Plans 5 and 6 append; Plan 3's trust store and hook read it.
export const trustExecutables: TrustExecutableResolver[] = [iosTrustExecutables, androidTrustExecutables];
