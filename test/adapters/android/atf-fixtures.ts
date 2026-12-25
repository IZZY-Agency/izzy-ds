import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { AtfResult } from '../../../src/adapters/android/render-results.js';

/** What the kit writes of an element that has no name and is told from every other, for results recorded before it did. */
export const NAMELESS_ELEMENT = { elementName: null, elementPlace: null, elementWindow: 1, elementUnplaced: null, elementId: 5 } as const;

/** A TSV of real ATF results (test/fixtures/android/atf/README.md), as the kit writes them into a result's `a11y`. */
export function atfTsv(
  name: 'box-jvm.tsv' | 'box-jvm-blind.tsv' | 'card-default-fr-jvm.tsv' | 'button-disabled-en-jvm.tsv' | 'button-loading-en-jvm.tsv',
): AtfResult[] {
  const file = path.join(import.meta.dirname, '../../fixtures/android/atf', name);
  const [header, ...lines] = readFileSync(file, 'utf8').trim().split('\n');
  const columns = header!.split('\t');
  // Task 19's box files predate the column: every node of that box is enabled (its README says why)
  const recorded = columns.includes('elementOrAncestorNotEnabled');
  return lines.map((line) => {
    const cell = Object.fromEntries(line.split('\t').map((v, i) => [columns[i], v]));
    const flag = cell.elementOrAncestorNotEnabled;
    if (recorded && flag !== 'true' && flag !== 'false') throw new Error(`${name}: elementOrAncestorNotEnabled is ${flag}`);
    return {
      check: cell.check!, type: cell.type as AtfResult['type'], id: Number(cell.resultId), element: cell.element!,
      // recorded before the kit wrote this fact: no NOT_RUN in these files has an id it decides on
      elementOrAncestorNotEnabled: recorded ? flag === 'true' : false, elementAgainstScrollableEdge: false, elementFullSize: null, message: cell.message!, ...NAMELESS_ELEMENT,
    };
  });
}
