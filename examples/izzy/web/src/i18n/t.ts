/// <reference types="vite/client" />
// The app's translation lookup. The catalogs are this folder's <locale>.json files (izzy.agency's own strings); the
// pseudo-locale's file appears only after `izzy-ds build`, so the glob picks it up when present.
const catalogs = import.meta.glob<{ default: Record<string, string> }>('./*.json', { eager: true });
const services = import.meta.glob<{ default: Service[] }>('../content/services/*.json', { eager: true });

export interface Service {
  slug: string;
  num: string;
  title: string;
  subtitle: string;
}

const pick = <T>(files: Record<string, { default: T }>, dir: string, locale: string): T => {
  const file = files[`${dir}${locale}.json`];
  if (file === undefined) throw new Error(`no catalog for locale ${locale} in ${dir}`);
  return file.default;
};

/** The lookup for one locale; a missing key throws, so a page never ships a key name as text. */
export function useTranslations(locale: string): (key: string) => string {
  const catalog = pick(catalogs, './', locale);
  return (key) => {
    // own properties only: an inherited name such as `constructor` is not a string of the catalog
    const value = Object.hasOwn(catalog, key) ? catalog[key] : undefined;
    if (typeof value !== 'string') throw new Error(`no string ${key} in the ${locale} catalog`);
    return value;
  };
}

/** The services list of one locale, in site order. */
export const servicesOf = (locale: string): Service[] => pick(services, '../content/services/', locale);

/** The locale a page renders in: its route's, else the default. */
export const localeOf = (current: string | undefined): string => current ?? 'en';

/** The izzy.agency locale a page links to: its own for en and fr; English for the pseudo-locale, whose slugs are English. */
export const siteLocale = (locale: string): 'en' | 'fr' => (locale === 'fr' ? 'fr' : 'en');

/** A service's own page on izzy.agency (Plan 4 Task 20): https://izzy.agency/<locale>/services/<the locale's slug>/. */
export const serviceHref = (locale: string, slug: string): string => `https://izzy.agency/${siteLocale(locale)}/services/${slug}/`;
