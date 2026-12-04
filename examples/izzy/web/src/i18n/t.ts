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
    const value = catalog[key];
    if (value === undefined) throw new Error(`no string ${key} in the ${locale} catalog`);
    return value;
  };
}

/** The services list of one locale, in site order. */
export const servicesOf = (locale: string): Service[] => pick(services, '../content/services/', locale);

/** The locale a page renders in: its route's, else the default. */
export const localeOf = (current: string | undefined): string => current ?? 'en';
