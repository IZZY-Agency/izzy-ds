// What a launch of the iOS edit tier reads, for Plan 3's trust store (Plan 5 Task 11; contract in
// src/core/trust-executables.ts: every file the launch reads, or the launch is not offered).
//
// At `edit` the source stage starts two programs (run-source.ts), and this resolver names what each reads that the
// repository or the izzy-ds package holds:
// - SwiftLint at SWIFTLINT_BIN, inside the repository (the kit's tools package resolves it). Pinned: the stage runs it
//   only when its sha256 is SWIFTLINT_SHA256, so that digest is `expected` here too.
// - The Swift checker and the rules file it reads (`rules` in its request), both in the package's native-dist/ and
//   both verified against native-dist/manifest.json before each run. Named only when the manifest lists both: without
//   them (a dev checkout, the ubuntu job) the checker never starts, because resolveChecker and checkerRequest verify
//   against the same manifest.
//
// Not named, and why:
// - Xcode. SwiftLint loads sourcekitd from the developer dir, and finds it through the machine's own /usr/bin/xcrun.
//   At `edit` that developer dir is DEVELOPER_DIR from the environment or the fixed default, i.e. Xcode as the
//   machine has it, like a JDK found through the environment for Android: the machine's own, not the repository's.
//   A developer dir the repository names (platforms.ios.options.developerDir) is refused at `edit` (toolchain.ts
//   tierDeveloperDir), because what sourcekitd loads from it can't be listed completely. A DEVELOPER_DIR that points into
//   the repository is still the environment's, not the repository's: the environment is the developer's, the rule
//   already in force for a JDK from the environment (Android install, finding M18; review codex-1 R05, declined).
// - The SwiftLint configurations. The edit tier passes only the kit's generated `.izzy-ds/cache/ios/swiftlint.yml`
//   (`--config`), which it writes again from its own text before every lint (swiftlint.ts writeConfig), and with
//   `--config` SwiftLint reads no `.swiftlint.yml` of the project, at the root or nested (SwiftLint 0.65.1 README,
//   "Nested Configurations"). A SwiftLint 0.65.1 configuration names rules and their regexes, paths, a built-in
//   reporter, a cache or baseline file, and parent or child configurations (files, or URLs it fetches); none of its keys
//   starts a program or loads code (the `Key` enum of its Configuration+Parsing.swift). The kit's own holds only
//   `custom_rules` (swiftlint-config.ts).
// - The Swift sources and String Catalogs the tools read: they are the input being checked, never run.
import path from 'node:path';
import type { Config } from '../../core/config.js';
import { loadNativeManifest } from '../../core/native.js';
import type { TrustedExecutable, TrustExecutableResolver } from '../../core/trust-executables.js';
import { CHECKER_RULES } from './source/checker.js';
import { CHECKER_BIN, SWIFTLINT_BIN, SWIFTLINT_SHA256 } from './toolchain.js';

const abs = (base: string, rel: string): string => path.join(base, ...rel.split('/'));

/** The resolver; `pkgRoot` is the izzy-ds package the trust store hashes (contract in trust-executables.ts). */
export const iosTrustExecutables: TrustExecutableResolver = async (root: string, config: Config, pkgRoot: string): Promise<TrustedExecutable[]> => {
  if (config.platforms.ios === undefined) return [];
  const out: TrustedExecutable[] = [{ path: abs(root, SWIFTLINT_BIN), expected: `sha256:${SWIFTLINT_SHA256}`, starts: true }];
  const files = await loadNativeManifest(pkgRoot).then((m) => m.files, () => ({} as Record<string, string>));
  const checker = Object.hasOwn(files, CHECKER_BIN) ? files[CHECKER_BIN] : undefined;
  const rules = Object.hasOwn(files, CHECKER_RULES) ? files[CHECKER_RULES] : undefined;
  if (checker !== undefined && rules !== undefined) {
    out.push({ path: abs(pkgRoot, CHECKER_BIN), expected: checker, starts: true }, { path: abs(pkgRoot, CHECKER_RULES), expected: rules });
  }
  return out;
};
