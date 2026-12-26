import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { AtfResult } from '../../../src/adapters/android/render-results.js';

/** What the kit writes of an element that has no name and is told from every other, for results recorded before it did. */
export const NAMELESS_ELEMENT = { elementKind: 'class', elementName: null, elementPlace: null, elementWindow: 1, elementUnplaced: null, elementId: 5 } as const;

/**
 * Test inputs as the kit writes them: a row that a test gave no element of its own (NAMELESS_ELEMENT's number) gets the shape of
 * its label's kind, and each element a number of its own, the same for all its rows. A row with a number of the test's own, or
 * without the keys (an older kit's), stays as it is.
 */
export function asTheKit(rows: AtfResult[]): AtfResult[] {
  const ids = new Map<string, number>();
  return rows.map((a) => {
    if (a.elementId !== NAMELESS_ELEMENT.elementId) return a;
    if (a.check === 'WindowNotRead' || (a.elementKind !== 'name' && a.element === 'none')) {
      const elementWindow = Number(/^window (\d+)$/.exec(a.element)?.[1] ?? a.elementWindow);
      return { ...a, elementKind: 'none', elementName: null, elementPlace: null, elementWindow, elementUnplaced: null, elementId: null };
    }
    const number = /^class:.*#(\d+)$/.exec(a.element)?.[1];
    if (a.elementKind === 'class' && number !== undefined) return { ...a, elementPlace: null, elementId: Number(number) };
    const named = { ...a, elementKind: 'name' as const, elementName: a.elementName ?? { name: a.element, count: 1 }, elementPlace: a.elementPlace ?? (a.elementUnplaced === null ? 1 : null) };
    const key = JSON.stringify([a.elementWindow, a.element, named.elementPlace]);
    if (!ids.has(key)) ids.set(key, 1000 + ids.size);
    return { ...named, elementId: ids.get(key)! };
  });
}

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
