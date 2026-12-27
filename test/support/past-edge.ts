import type { Page } from '@playwright/test';
import { expect } from 'vitest';

export type Side = 'left' | 'right' | 'top' | 'bottom';
/**
 * What a rendered check must report as cut off, measured in the page itself with none of the check's code, since a text's
 * width differs from one machine to the next: how far the box of `what` (`text`: the text in it) goes past the `side` of the
 * box, inside the border, of `edge`; past the page's sides without one. The report is that number rounded, so half a pixel
 * is all it may differ by.
 */
export async function past(page: Page, what: string, side: Side, edge: string | null = null, text = true): Promise<number> {
  const px = await page.evaluate(([what, side, edge, text]) => {
    const one = (selector: string): HTMLElement => {
      const all = document.querySelectorAll<HTMLElement>(selector);
      if (all.length !== 1) throw new Error(`${all.length} elements match ${selector}`);
      return all[0]!;
    };
    const range = document.createRange();
    range.selectNodeContents(one(what));
    const { left: x, right, top: y, bottom } = (text ? range : one(what)).getBoundingClientRect();
    // the letter spacing after a line's last letter is in the box of the text and shows nothing
    const blank = text ? Math.max(0, parseFloat(getComputedStyle(one(what)).letterSpacing) || 0) : 0;
    const box = { left: x, right: right - blank, top: y, bottom };
    if (edge === null) return side === 'left' ? -box.left : box.right - innerWidth;
    const e = one(edge);
    // not clientWidth and clientHeight, which are rounded: a box 171.5 px high would be 172
    const [outer, style] = [e.getBoundingClientRect(), getComputedStyle(e)];
    const border = (of: string) => parseFloat(style.getPropertyValue(`border-${of}-width`));
    return {
      left: outer.left + border('left') - box.left, right: box.right - outer.right + border('right'),
      top: outer.top + border('top') - box.top, bottom: box.bottom - outer.bottom + border('bottom'),
    }[side];
  }, [what, side, edge, text] as const);
  expect(px, `${what} is not past the ${side} edge`).toBeGreaterThan(1);
  return expect.closeTo(px, -Math.log10(2 * 0.51)) as number;
}
