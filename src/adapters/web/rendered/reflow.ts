// The reflow check (WCAG 2.2 SC 1.4.10, AA; issue #125): the one place that decides what fails. The suite measures the
// page (contentAt) at REFLOW_VIEWPORTS.narrow and, only when something is cut there, again at `wide`.
import type { PageContent } from './cut-content.js';

export const REFLOW_RULE = 'web/reflow';

export interface ReflowFault {
  element: string;
  by: number; // CSS px
  why: 'scrolls' | 'cut';
  text?: string; // with 'cut': the text that loses the most
}

/**
 * What fails at the narrow width: each element that makes the page scroll sideways, and each element whose text or control
 * is cut off there and whole at the wide width. What is cut at both widths is hidden on purpose (a skip link, a closed
 * drawer, the next slide), and what the wide page doesn't show at all has lost nothing (WCAG failure F102 is content that
 * the narrow page takes away). `wide` may be null only when `narrow` cuts nothing.
 */
export function reflowFaults(narrow: PageContent, wide: PageContent | null): ReflowFault[] {
  if (wide === null && narrow.cut.length > 0) throw new Error('reflowFaults needs the wide measurement when the narrow one has cut content');
  const faults = new Map<string, ReflowFault>();
  if (narrow.scrolls !== null) {
    const { by, elements } = narrow.scrolls;
    for (const e of elements.length > 0 ? elements : [{ element: 'html', by }]) faults.set(e.element, { ...e, why: 'scrolls' });
  }
  const whole = new Set(wide?.whole);
  for (const c of narrow.cut) {
    const had = faults.get(c.element);
    if (!whole.has(c.key) || had?.why === 'scrolls' || (had !== undefined && had.by >= c.by)) continue;
    faults.set(c.element, { element: c.element, by: c.by, why: 'cut', text: c.text });
  }
  return [...faults.values()];
}
