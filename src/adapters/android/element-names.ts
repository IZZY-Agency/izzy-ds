// How izzy-ds tells the elements of the framework's results apart, and prints them (issue #214). An element is its window,
// its name and its place among the elements of that window with that name: fields of the kit's result, never read out of a
// printed name, as a test tag can hold any text. The printed name says the same three, and a baseline entry knows an element
// by it alone, so no two elements may be printed alike: a tag written like something izzy-ds makes is printed in quotes, and
// a backslash or a character that does not print is written so that it can be told from the same thing typed out.
import { escapeControls } from '../../check/format.js';
import type { AtfResult, Unplaced } from './render-results.js';

/** The longest name an exception can use. The kit cuts a longer one to one character more (ElementNames.kt). */
export const MAX_ELEMENT_NAME = 200;

// what a printed name of izzy-ds's making looks like: another window's prefix, the class of an element without a name, no
// element at all, a number or the lack of a place behind a name, and a quoted name itself
const LOOKS_MADE = /^(?:window \d+: |class:|none$|")| \((?:\d+|place not known, element \d+)\)$/;

/**
 * Whether [a]'s printed element is a name an app wrote, and not its class or `none`, which the kit writes. The kit gives
 * the name an element has beside it, and cuts a long one.
 */
const named = (a: AtfResult): boolean =>
  a.elementPlace !== null || (a.elementName !== null && a.elementName.name === a.element.slice(0, MAX_ELEMENT_NAME + 1));

/** The element of [a] without its place: its name, and its window when that is not the preview's own. */
export function elementName(a: AtfResult): string {
  const shown = named(a) ? escapeControls(a.element.replaceAll('\\', '\\\\')) : a.element;
  const name = named(a) && LOOKS_MADE.test(a.element) ? `"${shown}"` : shown;
  return a.elementWindow === 1 ? name : `window ${a.elementWindow}: ${name}`;
}

/**
 * The element of [a] as its finding prints it. Elements of one window can have one resource name (the rows of a list, one test
 * tag): the second is `row (2)`, by its place among all of them, failing or not, so that a number stays with its element. One
 * whose place is not known has the framework's own number, which says which it is in this report and in no other; an element
 * without a name has that number already.
 */
export function printedElement(a: AtfResult): string {
  if (a.elementUnplaced !== null && named(a)) return `${elementName(a)} (place not known, element ${a.elementId})`;
  return a.elementPlace === null || a.elementPlace === 1 ? elementName(a) : `${elementName(a)} (${a.elementPlace})`;
}

/** What two results of one check share when they are on one element. */
export const elementKey = (a: AtfResult): string =>
  JSON.stringify([a.elementWindow, named(a), a.element, a.elementPlace, a.elementUnplaced === null ? null : a.elementId]);

// why no element of a window, or of the unit, can be told; `virtual` is about one element
const CHANGED: Record<Exclude<Unplaced, 'virtual'>, string> = {
  'tree-changed': "its window's accessibility tree gave another answer when it was read again",
  'tree-unread': "its window's accessibility tree could not be read a second time",
  'windows-changed': 'a window opened or closed while the screen was judged',
};

/** Why nobody can tell which element [a] is on, when that is so of every element of its window; else undefined. */
export const unknownWhy = (a: AtfResult): string | undefined =>
  a.elementUnplaced === null || a.elementUnplaced === 'virtual' ? undefined : `${CHANGED[a.elementUnplaced]}, so nothing shows which element this is`;

/** Why a baseline entry of [a]'s name could be another element's; `undefined` when the kit placed it. */
export function unplacedWhy(a: AtfResult): string | undefined {
  if (a.elementUnplaced === 'virtual') return `it is on a part that a view draws itself, and another element of its window has the name ${a.element} too, so nothing shows which of them it is; give each one a name of its own`;
  return unknownWhy(a);
}

/** What a unit says once of each window whose elements could not be told, and what to look for; null when every one could. */
export function unknownAdvice(results: readonly AtfResult[]): string | null {
  const said = new Set<string>();
  for (const a of results) {
    if (a.elementUnplaced === 'windows-changed') said.add('no element of this unit could be told from another: a window opened or closed while the screen was judged');
    else if (a.elementUnplaced === 'tree-changed') said.add(`no element of window ${a.elementWindow} could be told from another: its accessibility tree gave another answer when it was read again. Run the check again; if it says the same, a view of that window describes itself differently each time it is asked`);
    else if (a.elementUnplaced === 'tree-unread') said.add(`no element of window ${a.elementWindow} could be told from another: its accessibility tree could not be read a second time. Run the check again; if it says the same, a view of that window fails when it is asked to describe itself twice`);
  }
  return said.size === 0 ? null : [...said].sort().join('; ');
}
