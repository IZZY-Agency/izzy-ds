import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { AtfResult } from '../../../src/adapters/android/render-results.js';

/** A TSV of real ATF results (test/fixtures/android/atf/README.md), as the kit writes them into a result's `a11y`. */
export function atfTsv(name: 'box-jvm.tsv' | 'box-jvm-blind.tsv' | 'card-default-fr-jvm.tsv' | 'button-disabled-en-jvm.tsv'): AtfResult[] {
  const file = path.join(import.meta.dirname, '../../fixtures/android/atf', name);
  return readFileSync(file, 'utf8').trim().split('\n').slice(1).map((line) => {
    const [check, type, id, , element, message] = line.split('\t');
    return { check: check!, type: type as AtfResult['type'], id: Number(id), element: element!, message: message! };
  });
}
