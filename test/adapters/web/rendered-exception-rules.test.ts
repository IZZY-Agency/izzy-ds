// Which web rendered rules a spec's rendered-exceptions may cover (issue #160). The rule ids are the ones the web
// rendered stage reports (src/adapters/web/rendered/*); the axe ids are axe-core's.
import { describe, expect, it } from 'vitest';
import { webAdapter } from '../../../src/adapters/web/index.js';

describe('web renderedExceptionRules', () => {
  it.each(['web/axe/color-contrast', 'web/axe/link-name', 'web/axe/target-size'])('allows the axe audit rule %s', (rule) => {
    expect(webAdapter.renderedExceptionRules?.(rule)).toBe(true);
  });

  it.each([
    'web/visual-diff', // a screenshot comparison: update the golden instead
    'web/screenshot-missing',
    'web/hard-coded-string',
    'web/looping-animation',
    'web/transition-all',
    'web/impeccable/overused-font', // impeccable has its own reasoned inline marker
    'web/storybook-a11y/color-contrast',
    'web/storybook-a11y-override',
    'web/axe/', // no rule id
    'web/axe/color-contrast/x',
    'ios/a11y-contrast',
    'web/rendered-exception-unmatched',
  ])('refuses %s', (rule) => {
    expect(webAdapter.renderedExceptionRules?.(rule)).toBe(false);
  });
});
