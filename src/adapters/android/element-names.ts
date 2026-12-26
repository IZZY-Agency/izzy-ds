// How izzy-ds tells the elements of the framework's results apart, and prints them (issue #214). An element is its window,
// its name and its place among the elements of that window with that name: fields of the kit's result, never read out of a
// printed name, as a test tag can hold any text. Whether a label is a name or a class is such a field too (`elementKind`). The printed name says the same three, and a baseline entry knows an element
// by it alone, so no two elements may be printed alike: a tag written like something izzy-ds makes is printed in quotes, and
// a backslash or a character that does not print is written so that it can be told from the same thing typed out.
// A Compose element with a test tag is printed by it on both engines (issue #235). The JVM run printed it by its class and number
// before: a baseline entry of that form holds nothing now, so its finding is a new one, and --update-baseline removes the entry.
import { escapeControls } from '../../core/escape.js';
import type { AtfResult, Unplaced } from './render-results.js';

/** The longest name an exception can use. The kit cuts a longer one to one character more (ElementNames.kt). */
export const MAX_ELEMENT_NAME = 200;

// what a printed name of izzy-ds's making looks like: another window's prefix, the class of an element without a name, no
// element at all, a number or the lack of a place behind a name, and a quoted name itself. It decides how an app's name is
// printed, never what a label is: that is the kit's `elementKind`
const LOOKS_MADE = /^(?:window \d+: |class:|none$|")| \((?:\d+|place not known, element \d+)\)$/;

/** The element of [a] without its place: its name, and its window when that is not the preview's own. */
export function elementName(a: AtfResult): string {
  let name = a.element;
  if (a.elementKind === 'name') {
    const shown = escapeControls(a.element.replaceAll('\\', '\\\\'));
    name = LOOKS_MADE.test(a.element) ? `"${shown}"` : shown;
  }
  return a.elementWindow === 1 ? name : `window ${a.elementWindow}: ${name}`;
}

/**
 * The element of [a] as its finding prints it. Elements of one window can have one name (the rows of a list, one test tag or
 * resource name): the second is `row (2)`, by its place among all of them, failing or not, so that a number stays with its element. One
 * whose place is not known, whatever its kind, has the framework's own number, which says which it is in this report and in
 * no other.
 */
export function printedElement(a: AtfResult): string {
  if (a.elementUnplaced !== null) return `${elementName(a)} (place not known, element ${a.elementId})`;
  return a.elementPlace === null || a.elementPlace === 1 ? elementName(a) : `${elementName(a)} (${a.elementPlace})`;
}

/** What two results of one check share when they are on one element. A name and a class label of one text differ in it: a name has a place or a number of its own. */
export const elementKey = (a: AtfResult): string =>
  JSON.stringify([a.elementWindow, a.element, a.elementPlace, a.elementUnplaced === null ? null : a.elementId]);

// The reasons that are so of every element of a window, or of the unit: each is said once, by the unit (unknownAdvice)
const windowsTree = (a: AtfResult): string => `no element of window ${a.elementWindow} could be told from another: its accessibility tree`;
const OF_WINDOW: Record<Exclude<Unplaced, 'virtual' | 'element-changed'>, (a: AtfResult) => string> = {
  'windows-changed': () => 'no element of this unit could be told from another: a window opened or closed while the screen was judged. Run the check again; if it says the same, something in this preview opens or closes a window when it is asked to describe itself',
  'tree-changed': (a) => `${windowsTree(a)} had other elements, or the same ones elsewhere, when it was read again. Run the check again; if it says the same, a view of that window changes its elements each time it is asked`,
  'tree-unread': (a) => `${windowsTree(a)} could not be read a second time. Run the check again; if it says the same, a view of that window fails when it is asked to describe itself twice`,
};

/**
 * Why a baseline entry of [a]'s name could be another element's; `undefined` when the kit placed it. A reason that its whole
 * window shares is not repeated on each finding: it says where that is told.
 */
export function unplacedWhy(a: AtfResult): string | undefined {
  switch (a.elementUnplaced) {
    case null: return undefined;
    case 'virtual': return `it is on a part that a view draws itself, and another element of its window has the name ${a.element} too, so nothing shows which of them it is; give each one a name of its own`;
    case 'element-changed': return 'it described itself differently when it was read again (its text, its state or its bounds), so nothing shows that both are this element; let it stand still in this preview (a clock or a progress value can be given a fixed one)';
    case 'windows-changed': return "its place is not known; this unit's own line says why";
    default: return `its place is not known; this unit's own line says why, for window ${a.elementWindow}`;
  }
}

/** What a unit says once of each window whose elements could not be told, and what to look for; null when every one could. */
export function unknownAdvice(results: readonly AtfResult[]): string | null {
  const said = new Set<string>();
  for (const a of results) {
    if (a.elementUnplaced !== null && a.elementUnplaced !== 'virtual' && a.elementUnplaced !== 'element-changed') said.add(OF_WINDOW[a.elementUnplaced](a));
  }
  return said.size === 0 ? null : [...said].sort().join('; ');
}
