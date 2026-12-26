// The reflow check (WCAG 2.2 SC 1.4.10, AA; issue #125): the one place that decides what fails. The suite measures the
// page (contentAt) at REFLOW_VIEWPORTS.narrow and, only when something is cut there, again at `wide`.
import type { ContentItem, PageContent, Unjudged } from './cut-content.js';

export const REFLOW_RULE = 'web/reflow';

export interface ReflowFault {
  element: string;
  by: number; // CSS px
  why: 'scrolls' | 'cut' | 'unmatched'; // 'unmatched': cut, and nothing on the wide page is clearly the same item
  text?: string; // not with 'scrolls': the text that loses the most
}

/**
 * Whether the wide page shows an item of the narrow one whole; null when nothing there is clearly the same. An id or test
 * id that one element has decides first and alone: the same is the element with that id, whatever it says, and nothing when
 * the wide page has none. Without one the same is the element or role with its text (or accessible name), one with the
 * same shared id, or none as the item, before the others. Among equals that the wide page doesn't treat alike (one shown,
 * one in a closed menu) the text decides, then the place.
 */
function matcher(narrow: PageContent, wide: PageContent): (item: ContentItem) => boolean | null {
  type Seen = ContentItem & { whole: boolean };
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
  const all: Seen[] = [...wide.whole.map((w) => ({ ...w, whole: true })), ...wide.cut.map((w) => ({ ...w, whole: false }))];
  const [ids, names, here] = [group(all, (i) => i.id), group(all, nameKey), group([...narrow.whole, ...narrow.cut], (i) => i.id)];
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
    return null;
  };
}
/** The path of the item's element: a text's place ends in its number there. */
const elementOf = (i: ContentItem) => i.place.replace(/#\d+$/, '');

/**
 * What fails at the narrow width: each element that makes the page scroll sideways, and each element whose text or control
 * is cut off there and whole at the wide width, or not found there and still partly in view. What is cut at both widths is
 * hidden on purpose (a skip link, a closed drawer, the next slide), and so is what only the narrow page has and shows
 * nothing of (parkedCount). `wide` may be null only when `narrow` cuts nothing.
 */
export function reflowFaults(narrow: PageContent, wide: PageContent | null): ReflowFault[] {
  const faults = new Map<string, ReflowFault>(narrow.scrolls.map((s) => [s.element, { ...s, why: 'scrolls' }]));
  if (narrow.cut.length === 0) return [...faults.values()];
  if (wide === null) throw new Error('reflowFaults needs the wide measurement when the narrow one has cut content');
  const wholeAt = matcher(narrow, wide);
  for (const c of narrow.cut) {
    const had = faults.get(c.element);
    const whole = wholeAt(c);
    if (whole === false || (whole === null && c.gone) || had?.why === 'scrolls' || (had !== undefined && had.by >= c.by)) continue;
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

const KINDS: Record<keyof Unjudged, string> = { shadow: 'content in a shadow root', shape: 'content under a clip-path or a mask', frame: 'content in a frame' };

/** What the check couldn't look at on this page, in one sentence for the unit's detail; null when there is none. */
export function unjudgedNote(u: Unjudged, parked: number): string | null {
  const has = (Object.keys(KINDS) as (keyof Unjudged)[]).filter((k) => u[k] > 0).map((k) => `${KINDS[k]} (${u[k]} on this page)`);
  if (parked > 0) has.push(parked === 1 ? '1 element exists only at 320 px and lies wholly out of view' : `${parked} elements exist only at 320 px and lie wholly out of view`);
  return has.length === 0 ? null : `not judged for being cut off at 320 px: ${has.join(', ')}`;
}
