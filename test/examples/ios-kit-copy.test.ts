// The kit files the iOS install copied into the example (Plan 5 Task 12) are the kit's own: the test kit byte for byte,
// and the SwiftLint config at the example's level (strict, so error).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { swiftlintConfigYaml } from '../../src/adapters/ios/source/swiftlint-config.js';

const ROOT = path.join(import.meta.dirname, '../..');
const EXAMPLE = path.join(ROOT, 'examples/izzy');
const COPY = path.join(EXAMPLE, '.izzy-ds/ios/IzzyDSTestKit');
const KIT = path.join(ROOT, 'native/ios/IzzyDSTestKit');
const SKIP = new Set(['Tests', '.build', '.swiftpm', 'DerivedData', 'xcuserdata']);

const digest = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

function files(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const child = rel === '' ? e.name : `${rel}/${e.name}`;
    if (e.isDirectory()) out.push(...files(dir, child));
    else if (e.isFile()) out.push(child);
  }
  return out.sort();
}

describe('the iOS kit files in the example', () => {
  it('holds the test kit as the kit has it', () => {
    expect(existsSync(COPY)).toBe(true);
    const copied = files(COPY);
    // every file of the kit, too: a kit file added later is not in an older copy
    expect(copied).toEqual(files(KIT));
    for (const f of copied) expect(digest(path.join(COPY, f)), f).toBe(digest(path.join(KIT, f)));
  });

  it('holds the SwiftLint config of a strict project', () => {
    expect(readFileSync(path.join(EXAMPLE, '.izzy-ds/ios/swiftlint.yml'), 'utf8')).toBe(swiftlintConfigYaml('error'));
  });
});
