// The registered iOS adapter on a Mac whose only developer tools are the Command Line Tools (ruling 2, 2026-12-15).
// Test inputs throughout: no DEVELOPER_DIR, nothing at the default developer dir (support.ts's deps), and the fake checker
// and kit of test/adapters/ios/install/support.ts, so no test using these needs Xcode or a Mac.
import { expect } from 'vitest';
import { iosAdapter } from '../../../src/adapters/ios/index.js';
import { iosInstallSteps } from '../../../src/adapters/ios/install/steps.js';
import { resolveDeveloperDir } from '../../../src/adapters/ios/toolchain.js';
import type { Adapter } from '../../../src/core/adapter.js';
import { entryChecker, kitPkg } from '../../adapters/ios/install/support.js';
import { deps } from '../../adapters/ios/source/support.js';

/** The iOS adapter's deps on a Mac with the Command Line Tools alone (test input). */
export const macWithoutXcode = () => deps(entryChecker().exec, { pkgRoot: kitPkg(), env: { PATH: '/usr/bin' } });
/** The registered iOS adapter, its install steps run with `macWithoutXcode`. */
export const iosWithoutXcode = (): Adapter => ({ ...(iosAdapter as Adapter), installSteps: (ctx) => iosInstallSteps(ctx, macWithoutXcode()) });
export const xcodeMessage = () => resolveDeveloperDir({}, macWithoutXcode()).then(() => expect.fail('found an Xcode'), (e: unknown) => (e as Error).message);
