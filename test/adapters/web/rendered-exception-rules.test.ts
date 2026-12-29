// Which web rendered rules a spec's rendered-exceptions may cover (issue #160). The rule ids are the ones the web
// rendered stage reports (src/adapters/web/rendered/*); the axe ids are axe-core's, at the version the kit pins.
import { describe, expect, it } from 'vitest';
import { webAdapter } from '../../../src/adapters/web/index.js';
import { AXE_VERSION } from '../../../src/adapters/web/rendered/axe-rules.js';

const verdict = (rule: string) => webAdapter.renderedExceptionRules?.(rule);

describe('web renderedExceptionRules', () => {
  it.each(['web/axe/color-contrast', 'web/axe/link-name', 'web/axe/target-size'])('allows the axe audit rule %s', (rule) => {
    expect(verdict(rule)).toEqual({ allowed: true });
  });

  it("allows web/reflow, whose criterion exempts content that needs two dimensions (issue #125)", () => {
    expect(verdict('web/reflow')).toEqual({ allowed: true });
  });

  it('allows web/text-spacing, whose criterion is met where the page shows the text another way (issue #126)', () => {
    expect(verdict('web/text-spacing')).toEqual({ allowed: true });
  });

  it('allows an axe rule at 320 px, web/axe-320/<rule>, by the same list (issue #270)', () => {
    expect(verdict('web/axe-320/target-size')).toEqual({ allowed: true });
    expect(verdict('web/axe-320/taget-size')).toEqual({ allowed: false, why: `taget-size is not a rule of axe-core ${AXE_VERSION}` });
  });

  it.each([
    'web/axe-320/', 'web/axe-320/target-size/x', 'web/axe-640/target-size', 'web/reflow/x', 'web/text-spacing/x',
    'web/visual-diff', // a screenshot comparison: update the golden instead
    'web/screenshot-missing',
    'web/hard-coded-string',
    'web/looping-animation',
    'web/transition-all',
    'web/animated-layout-property',
    'web/hover-scale',
    'web/impeccable/overused-font', // impeccable has its own reasoned inline marker
    'web/storybook-a11y/color-contrast',
    'web/storybook-a11y-override',
    'web/axe/', // no rule id
    'web/axe/color-contrast/x',
    'ios/a11y-contrast',
    'web/rendered-exception-unmatched',
  ])('refuses %s', (rule) => {
    expect(verdict(rule)).toEqual({ allowed: false, why: "only axe's audit, web/axe/<rule> and web/axe-320/<rule>, web/reflow and web/text-spacing can be excepted on web" });
  });

  // review finding 8: a misspelt axe rule is refused, never left to match nothing
  it.each(['colro-contrast', 'Color-Contrast', 'color_contrast'])('refuses web/axe/%s, which is not a rule of the pinned axe-core', (id) => {
    expect(verdict(`web/axe/${id}`)).toEqual({ allowed: false, why: `${id} is not a rule of axe-core ${AXE_VERSION}` });
  });
});
