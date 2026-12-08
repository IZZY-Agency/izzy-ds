import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// rules-core is compiled once per detekt engine (v1: kotlin-compiler-embeddable PSI, v2: kotlin-compiler PSI), so
// its sources reach PSI only through the per-engine agency.izzy.ds.rules.psi typealiases and never name detekt.
const RULES_CORE_SRC = fileURLToPath(new URL('../../native/android/rules-core/src/', import.meta.url));
const FORBIDDEN = [
  'io.gitlab.arturbosch.detekt',
  'dev.detekt',
  'import com.intellij',
  'import org.jetbrains.kotlin.com.intellij',
  // a fully qualified reference is an import by another name
  'com.intellij.',
];

function sourceFiles(): string[] {
  return readdirSync(RULES_CORE_SRC, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(RULES_CORE_SRC, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

describe('rules-core boundary', () => {
  it('scans the main and test sources', () => {
    const files = sourceFiles();
    expect(files.some((f) => f.startsWith('main/kotlin/') && f.endsWith('.kt'))).toBe(true);
    expect(files.some((f) => f.startsWith('test/kotlin/') && f.endsWith('.kt'))).toBe(true);
  });

  it.each(FORBIDDEN)('no file under rules-core/src contains %s', (needle) => {
    const offenders = sourceFiles().filter((f) => readFileSync(join(RULES_CORE_SRC, f), 'utf8').includes(needle));
    expect(offenders).toEqual([]);
  });
});
