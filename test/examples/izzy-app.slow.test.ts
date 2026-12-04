// The IZZY example app's own logic (Plan 4 Task 19, review round 1): the translation lookup, the Button's props and
// the service links. The modules are the app's; vitest resolves their import.meta.glob as Vite does.
// Slow-tier file: the app's tsconfig extends `astro/tsconfigs/strict`, which Vite reads to transform the app's
// modules, so this file loads only where the example is installed (`npm ci --prefix examples/izzy/web`). The `web`
// CI job installs it and runs this directory with IZZY_DS_SLOW_TESTS=1; a plain `npm test` on a fresh clone doesn't.
import { describe, expect, it } from 'vitest';
import { appearanceAttributes } from '../../src/adapters/web/tokens/appearance.js';
import { buttonElement } from '../../examples/izzy/web/src/components/button.js';
import { applyPageQuery } from '../../examples/izzy/web/src/layouts/page-query.js';
import { serviceHref, servicesOf, useTranslations } from '../../examples/izzy/web/src/i18n/t.js';

describe('useTranslations', () => {
  it('returns the catalog value for a key it holds', () => {
    expect(useTranslations('fr')('contact.cta')).toBe('RÉSERVER UN APPEL DE CADRAGE');
  });

  it('throws for a missing key and for an inherited property name', () => {
    const t = useTranslations('en');
    expect(() => t('nav.nothing')).toThrow('no string nav.nothing in the en catalog');
    for (const key of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) expect(() => t(key), key).toThrow(`no string ${key}`);
  });
});

describe('buttonElement', () => {
  it('is a link with an href and a button without one', () => {
    expect(buttonElement({ href: '/en/' })).toBe('a');
    expect(buttonElement({})).toBe('button');
    expect(buttonElement({ disabled: true, loading: true })).toBe('button');
  });

  it('refuses disabled or loading on a link', () => {
    expect(() => buttonElement({ href: '/en/', disabled: true })).toThrow('Button: disabled and loading belong to the native button; a link (href) cannot be disabled or loading');
    expect(() => buttonElement({ href: '/en/', loading: true })).toThrow('a link (href) cannot be disabled or loading');
  });
});

describe('serviceHref', () => {
  it("is the service's own page on izzy.agency, with the locale's slug", () => {
    const fr = servicesOf('fr')[0]!;
    expect(serviceHref('fr', fr.slug)).toBe('https://izzy.agency/fr/services/formation-ia/');
    expect(serviceHref('en', servicesOf('en')[0]!.slug)).toBe('https://izzy.agency/en/services/ai-training/');
  });

  it('sends the pseudo-locale to the English page', () => {
    expect(serviceHref('en-XA', 'ai-training')).toBe('https://izzy.agency/en/services/ai-training/');
  });
});

// X05: the page query applied to <html>. The element is a test input: a record of the attributes set.
describe('applyPageQuery', () => {
  const run = (search: string) => {
    const set: Record<string, string> = {};
    applyPageQuery({ setAttribute: (n, v) => void (set[n] = v) }, new URLSearchParams(search), appearanceAttributes);
    return set;
  };

  it('applies the brand, the direction and the appearance', () => {
    expect(run('brand=izzy&theme=dark-high-contrast&dir=rtl')).toEqual({ 'data-brand': 'izzy', dir: 'rtl', 'data-theme': 'dark', 'data-contrast': 'more' });
  });

  it('keeps a valid brand and direction when the appearance is unsupported, and sets no appearance', () => {
    expect(run('brand=izzy&theme=system&dir=rtl')).toEqual({ 'data-brand': 'izzy', dir: 'rtl' });
  });

  it('ignores a direction other than ltr or rtl', () => {
    expect(run('dir=up')).toEqual({});
  });
});
