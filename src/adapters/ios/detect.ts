// Whether a repo is an iOS project (Plan 5 Task 1): `.izzy-ds/config.json` configures `platforms.ios` (as the web
// adapter's detect does), or an Xcode project builds for iphoneos, or a SwiftPM manifest declares `.iOS(`. Projects
// under the kit's own folder, dependency managers' and build output folders are not the repo's own.
import { ConfigError, FILE_FIELD, loadConfig } from '../../core/config.js';
import { expandRepoGlobs } from '../../core/glob.js';
import { readTextCapped } from '../../core/safe-fs.js';

const SKIP = ['.izzy-ds', 'Pods', 'node_modules', '.build', 'DerivedData', 'Carthage', '.git'];
const MAX_BYTES = 8 * 1024 * 1024;

export async function detectIos(root: string): Promise<boolean> {
  try {
    if ((await loadConfig(root)).platforms.ios !== undefined) return true;
  } catch (err) {
    if (!(err instanceof ConfigError && err.field === FILE_FIELD)) throw err; // no config: look for a project
  }
  const files = await expandRepoGlobs(root, ['**/*.xcodeproj/project.pbxproj', '**/Package.swift'], [], { skipNames: SKIP });
  for (const file of files) {
    const { text, tooLarge } = await readTextCapped(root, file, MAX_BYTES).catch(() => ({ text: '', tooLarge: true }));
    if (tooLarge) continue;
    if (file.endsWith('.pbxproj') ? /\bSDKROOT = iphoneos;/.test(text) : /\.iOS\(/.test(text)) return true;
  }
  return false;
}
