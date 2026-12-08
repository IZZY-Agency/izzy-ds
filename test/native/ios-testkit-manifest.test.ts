import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The npm package ships the iOS test kit without Tests/ (scripts/build-native-ios.sh). SwiftPM refuses a manifest that
// names a target whose folder is missing, so the kit's Package.swift declares its test target only where that folder is.
// Read as text, so this holds on every host; test/scripts/build-native-ios.e2e.test.ts asks SwiftPM itself on a Mac.
const manifest = readFileSync(path.resolve(import.meta.dirname, '../../native/ios/IzzyDSTestKit/Package.swift'), 'utf8')
  .replace(/^\s*\/\/(?! swift-tools-version).*$/gm, '');

/** The text of the array that `hasTests ? [ … ] : []` adds, or '' when there is none. */
function conditionalTargets(source: string): string {
  const start = /hasTests\s*\?\s*\[/.exec(source);
  if (start === null) return '';
  let depth = 1;
  for (let i = start.index + start[0].length; i < source.length; i++) {
    if (source[i] === '[') depth++;
    else if (source[i] === ']' && --depth === 0) {
      return /^\]\s*:\s*\[\s*\]/.test(source.slice(i)) ? source.slice(start.index + start[0].length, i) : '';
    }
  }
  return '';
}

const count = (source: string) => source.split('.testTarget(').length - 1;

describe('the iOS test kit manifest', () => {
  it('declares every test target only under hasTests', () => {
    expect(count(manifest)).toBeGreaterThan(0);
    expect(count(conditionalTargets(manifest))).toBe(count(manifest));
  });

  it('decides hasTests by the test folder in its own package directory, and by nothing else', () => {
    expect(manifest).toMatch(/let hasTests = FileManager\.default\.fileExists\(atPath: Context\.packageDirectory \+ "\/Tests\/IzzyDSTestKitTests"\)\n/);
    expect(manifest).not.toMatch(/environment|ProcessInfo|getenv|#file|#filePath|currentDirectory/);
  });
});
