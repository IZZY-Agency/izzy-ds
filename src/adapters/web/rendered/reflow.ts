// The reflow check (WCAG 2.2 SC 1.4.10, AA; issue #125): the one place that decides what fails. The suite measures the
// page (contentAt) at REFLOW_VIEWPORTS.narrow and, only when something is cut there, again at `wide`.
import type { UnjudgedItem } from '../../../core/unjudged.js';
import { elementOf, lookedPast, unjudgedOn, type ContentItem, type PageContent, type Unjudged } from './cut-content.js';

export const REFLOW_RULE = 'web/reflow';

export interface ReflowFault {
  element: string;
  by: number; // CSS px
  why: 'scrolls' | 'cut' | 'unmatched'; // 'unmatched': cut, and nothing on the wide page is clearly the same item
  text?: string; // not with 'scrolls': the text that loses the most
  root?: true; // with 'scrolls' alone: it is the box of <html> itself (PageContent)
}

/**
 * Whether the wide page shows an item of the narrow one whole; null when nothing there is clearly the same. An id or test
 * id that one element has decides first and alone: the same is the element with that id, whatever it says, and nothing when
 * the wide page has none. Without one the same is the element or role with its text (or accessible name), one with the
 * same shared id, or none as the item, before the others. Among equals that the wide page doesn't treat alike (one shown,
 * one in a closed menu) the text decides, then the place. 'unsure': it is there, and whether it is whole can't be told,
 * whatever the reason.
 */
function matcher(narrow: PageContent, wide: PageContent): (item: ContentItem) => boolean | 'unsure' | null {
  type Seen = ContentItem & { whole: boolean | 'unsure' };
  const nameKey = (i: ContentItem) => JSON.stringify([i.kind, i.name]);
  const group = <T extends ContentItem>(items: T[], key: (i: T) => string) => {
    const by = new Map<string, T[]>();
    for (const i of items) {
      const had = by.get(key(i));
      if (had === undefined) by.set(key(i), [i]);
      else had.push(i);
    }
    return by;
  };
  const all: Seen[] = [...wide.whole.map((w) => ({ ...w, whole: true })), ...wide.cut.map((w) => ({ ...w, whole: false })), ...wide.unsure.map((w) => ({ ...w, whole: 'unsure' as const }))];
  const [ids, names, here] = [group(all, (i) => i.id), group(all, nameKey), group([...narrow.whole, ...narrow.cut, ...narrow.unsure], (i) => i.id)];
  const elements = (items: ContentItem[]) => new Set(items.map(elementOf)).size;
  return (item) => {
    const byId = ids.get(item.id) ?? [];
    const named = names.get(nameKey(item)) ?? [];
    const alike = named.filter((w) => w.id === item.id);
    const own = item.id !== '' && elements(here.get(item.id)!) === 1 && elements(byId) <= 1;
    const same = own ? byId : alike.length > 0 ? alike : named;
    for (const m of [same, same.filter((w) => w.name === item.name), same.filter((w) => w.place === item.place)]) {
      if (new Set(m.map((w) => w.whole)).size === 1) return m[0]!.whole;
    }
    // whichever it is, it isn't known to be whole there
    return same.length > 0 && same.every((w) => w.whole !== true) ? 'unsure' : null;
  };
}

/**
 * What fails at the narrow width: each element that makes the page scroll sideways, and each element whose text or control
 * is cut off there and whole at the wide width, or not found there and still partly in view. What is cut at both widths is
 * hidden on purpose (a skip link, a closed drawer, the next slide), and so is what only the narrow page has and shows
 * nothing of (parkedCount). What the wide page has and can't be judged there fails nothing (doubtfulCount). `wide` may be null only when `narrow` cuts nothing.
 */
export function reflowFaults(narrow: PageContent, wide: PageContent | null): ReflowFault[] {
  const faults = new Map<string, ReflowFault>(narrow.scrolls.map((s) => [s.element, { ...s, why: 'scrolls' }]));
  if (narrow.cut.length === 0) return [...faults.values()];
  if (wide === null) throw new Error('reflowFaults needs the wide measurement when the narrow one has cut content');
  const wholeAt = matcher(narrow, wide);
  for (const c of narrow.cut) {
    const had = faults.get(c.element);
    const whole = wholeAt(c);
    if (whole === false || whole === 'unsure' || (whole === null && c.gone) || had?.why === 'scrolls' || (had !== undefined && had.by >= c.by)) continue;
    faults.set(c.element, { element: c.element, by: c.by, why: whole === null ? 'unmatched' : 'cut', text: c.name.slice(0, 80) });
  }
  return [...faults.values()];
}

/** How many elements with cut content the wide page lacks and the narrow one shows nothing of: parked there, not judged. */
export function parkedCount(narrow: PageContent, wide: PageContent | null): number {
  if (wide === null) return 0;
  const wholeAt = matcher(narrow, wide);
  return new Set(narrow.cut.filter((c) => c.gone && wholeAt(c) === null).map(elementOf)).size;
}

/** How many elements with cut content are on the wide page too, where whether they are whole can't be told. */
export function doubtfulCount(narrow: PageContent, wide: PageContent | null): number {
  if (wide === null) return 0;
  const wholeAt = matcher(narrow, wide);
  return new Set(narrow.cut.filter((c) => wholeAt(c) === 'unsure').map(elementOf)).size;
}

/**
 * What the check left unjudged on this page, as data: what unjudgedNote says in words. What is parked or doubtful was
 * measured as cut off, so a finding would name just the element the measurement names.
 */
export function reflowUnjudged(narrow: PageContent, wide: PageContent | null): UnjudgedItem[] {
  const out = unjudgedOn(narrow);
  if (wide === null) return out;
  const wholeAt = matcher(narrow, wide);
  for (const c of narrow.cut) {
    const whole = wholeAt(c);
    if (whole === 'unsure') out.push({ why: "content cut off at 320 px that can't be judged at 1280 px", element: c.element });
    else if (whole === null && c.gone) out.push({ why: 'content that exists only at 320 px and lies wholly out of view', element: c.element });
  }
  return out;
}

/**
 * The first thing that differs between two measurements of a page and can change what is decided on them, in words; null
 * when there is none, and the page is at rest. What makes the page scroll, and what is cut off and by how much, give or
 * take the pixel that rounding moves, and what an earlier measurement knew and is lost; with `wide`, for a page that others
 * are compared with, also what is whole. Items are told by their place, so a text that changes in place (a clock) moves nothing.
 */
export function firstMove(before: PageContent, after: PageContent, wide: boolean): string | null {
  type Fact = { who: string; is: string; by: number };
  const who = (i: ContentItem) => `${i.name === '' ? 'a control' : JSON.stringify(i.name.slice(0, 80))} (${i.place})`;
  const facts = (c: PageContent) => new Map<string, Fact>([
    ...c.scrolls.map((s): [string, Fact] => [`page ${s.element}`, { who: s.element, is: 'past the edge of the page', by: s.by }]),
    ...c.cut.map((i): [string, Fact] => [i.place, { who: who(i), is: i.gone ? 'wholly out of view' : 'cut off', by: i.by }]),
    ...c.missing.filter((m) => m.how === 'lost').map((m): [string, Fact] => [m.key, { who: m.element, is: 'nowhere in view', by: 0 }]),
    ...(wide ? c.whole : []).map((i): [string, Fact] => [i.place, { who: who(i), is: 'entirely in view', by: 0 }]),
  ]);
  const [a, b] = [facts(before), facts(after)];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const [x, y] = [a.get(key), b.get(key)];
    if (x !== undefined && y !== undefined && x.is === y.is && Math.abs(x.by - y.by) <= 1) continue;
    const page = key.startsWith('page ');
    const say = (f: Fact | undefined) => {
      if (f === undefined) return page ? 'not past the edge of the page' : wide ? 'not there' : 'not cut off';
      return page ? `${f.by} px ${f.is}` : f.by === 0 ? f.is : `${f.is} by ${f.by} px`;
    };
    return `${(x ?? y)!.who}: ${say(x)}, then ${say(y)}`;
  }
  return null;
}

/** What the check couldn't look at on this page, in one sentence for the unit's detail; null when there is none. */
export function unjudgedNote(u: Unjudged, parked: number, doubtful = 0): string | null {
  const has = lookedPast(u);
  if (parked > 0) has.push(parked === 1 ? '1 element exists only at 320 px and lies wholly out of view' : `${parked} elements exist only at 320 px and lie wholly out of view`);
  if (doubtful > 0) has.push(`${doubtful === 1 ? '1 element is' : `${doubtful} elements are`} cut off there and can't be judged at 1280 px`);
  return has.length === 0 ? null : `not judged for being cut off at 320 px: ${has.join(', ')}`;
}
