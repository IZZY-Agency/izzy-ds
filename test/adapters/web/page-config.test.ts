// PR #29 review F06: a rendered unit is judged only on a page that is in the configuration it names. The configurations
// and attribute values below are test inputs.
import { describe, expect, it } from 'vitest';
import { pageConfigProblem, type PageConfig } from '../../../src/adapters/web/rendered/suite.js';
import { decoratorRegistration } from '../../../src/adapters/web/storybook-registration.js';
import type { RenderConfig } from '../../../src/core/types.js';

const asked: RenderConfig = { brand: 'izzy', appearance: 'dark-high-contrast', direction: 'rtl', textSize: 'default', locale: 'en-XA' };
const shows: PageConfig = { brand: 'izzy', theme: 'dark', contrast: 'more', dir: 'rtl', lang: 'en-XA' };

describe('pageConfigProblem', () => {
  it('passes a page in the asked brand, appearance, direction and locale (lang compared case-insensitively)', () => {
    expect(pageConfigProblem(shows, asked, true)).toBeNull();
    expect(pageConfigProblem({ ...shows, lang: 'en-xa' }, asked, false)).toBeNull();
    expect(pageConfigProblem({ ...shows, contrast: null, theme: 'light' }, { ...asked, appearance: 'light' }, false)).toBeNull();
  });

  it("names a Storybook story left in the preview's defaults (no decorator registered), and the registration to add", () => {
    const problem = pageConfigProblem({ brand: null, theme: null, contrast: null, dir: null, lang: 'en' }, asked, true);
    expect(problem).toBe(
      "the page isn't in the configuration this unit names, so nothing was checked under its name: <html> has data-brand (absent), not \"izzy\"; " +
        'data-theme (absent), not "dark"; data-contrast (absent), not "more"; dir (absent), not "rtl"; lang "en", not "en-XA". ' +
        `Storybook didn't apply the izzy-ds globals to this story: ${decoratorRegistration('.storybook')} (or your Storybook config folder)`,
    );
  });

  it('names a single attribute a project decorator overrode after the izzy-ds one', () => {
    expect(pageConfigProblem({ ...shows, dir: 'ltr' }, asked, true)).toMatch(/<html> has dir "ltr", not "rtl"\. Storybook didn't apply/);
  });

  it('flags a high-contrast mark left on a page asked for the plain appearance', () => {
    expect(pageConfigProblem(shows, { ...asked, appearance: 'dark' }, false)).toMatch(/data-contrast "more", not \(absent\)/);
  });
});
