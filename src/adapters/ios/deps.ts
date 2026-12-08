// What the iOS adapter takes from its surroundings, so tests replace each part (Plan 5 Task 1).
import { packageRoot } from '../../core/package-root.js';
import { execFileExec, type Exec } from './exec.js';
import { DEFAULT_DEVELOPER_DIR } from './toolchain.js';

export interface IosDeps {
  exec: Exec;
  env: NodeJS.ProcessEnv;
  os: NodeJS.Platform;
  pkgRoot: string; // the izzy-ds package: native-dist/ lives here
  defaultDeveloperDir: string;
  // the SwiftLint executable's sha256; unset means SWIFTLINT_SHA256 (toolchain.ts). Only tests set it, for their
  // test-input binary.
  swiftlintSha256?: string;
}

export function defaultIosDeps(): IosDeps {
  return { exec: execFileExec, env: process.env, os: process.platform, pkgRoot: packageRoot(), defaultDeveloperDir: DEFAULT_DEVELOPER_DIR };
}
