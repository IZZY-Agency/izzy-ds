// How izzy-ds tells the elements of the framework's results apart, and prints them (issue #214). An element is its window,
// its name and its place among the elements of that window with that name: fields of the kit's result, never read out of a
// printed name, as a test tag can hold any text. The printed name says the same three, and a baseline entry knows an element
// by it alone, so no two elements may be printed alike: a tag written like something izzy-ds makes is printed in quotes.
import type { AtfResult } from './render-results.js';

// what a printed name of izzy-ds's making looks like: another window's prefix, the class of an element without a name, no
// element at all, a number behind a shared name, and a quoted name itself
const LOOKS_MADE = /^(?:window \d+: |class:|none$|")| \(\d+\)$/;

/** Whether [a]'s printed element is a resource name, which an app writes, and not its class or `none`, which the kit does. */
const named = (a: AtfResult): boolean =>
  a.elementPlace != null || a.elementUnplaced === 'virtual' || (a.elementUnplaced === 'tree-changed' && !/^(?:class:.*#\d+|none)$/s.test(a.element));

/** A kit of before #214 wrote the window into the name and counted places among the elements the framework had. */
const olderKit = (a: AtfResult): boolean => a.elementWindow === undefined;

/** The element of [a] without its place: its name, and its window when that is not the preview's own. */
export function elementName(a: AtfResult): string {
  if (olderKit(a)) return a.element;
  const name = named(a) && LOOKS_MADE.test(a.element) ? `"${a.element}"` : a.element;
  return a.elementWindow === 1 ? name : `window ${a.elementWindow}: ${name}`;
}

/**
 * The element of [a] as its finding prints it. Elements of one window can have one resource name (the rows of a list, one test
 * tag): the second is `row (2)`, by its place among all of them, failing or not, so that a number stays with its element.
 */
export function printedElement(a: AtfResult): string {
  return olderKit(a) || a.elementPlace == null || a.elementPlace === 1 ? elementName(a) : `${elementName(a)} (${a.elementPlace})`;
}

/**
 * What two results of one check share when they are on one element, or cannot be told apart by anyone ([unplacedWhy]). Those
 * of an older kit are each their own: it says too little of which element they are on.
 */
export const elementKey = (a: AtfResult): string | AtfResult =>
  olderKit(a) ? a : JSON.stringify([a.elementWindow, named(a), a.element, a.elementPlace, a.elementUnplaced]);

export const TREE_CHANGED = "the screen's accessibility tree changed while it was judged, so nothing shows which element this is; run the check again";

/**
 * Why nobody knows which element of its name [a] is on: a baseline entry of that name could be another one's. `undefined` when
 * the kit placed it. [cli] is how this project runs izzy-ds.
 */
export function unplacedWhy(a: AtfResult, cli: string): string | undefined {
  if (olderKit(a)) return `this project's copy of the kit is older than this izzy-ds and does not say which of the elements printed as ${a.element} it is on; run ${cli} update`;
  if (a.elementUnplaced === 'tree-changed') return TREE_CHANGED;
  if (a.elementUnplaced === 'virtual') return `it is on a part that a view draws itself, and another element of its window has the name ${a.element} too, so nothing shows which of them it is; give each one a name of its own`;
  return undefined;
}
