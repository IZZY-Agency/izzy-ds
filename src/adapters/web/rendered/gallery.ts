import { readTextSafe } from '../../../core/safe-fs.js';
import type { RenderConfig } from '../../../core/types.js';
import type { GallerySpec } from '../options.js';

export interface GalleryEntry {
  component: string;
  state: string;
  storyId?: string;
}

const enc = encodeURIComponent;
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function parseJson(text: string, where: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${where}: not valid JSON: ${(err as Error).message}`, { cause: err });
  }
}

// 'PseudoLong' -> 'pseudo-long', 'Disabled' -> 'disabled'
const stateOf = (exportName: string): string => exportName.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

/**
 * The stories of a Storybook v5 `index.json` (`{ v: 5, entries }`): a `story` entry whose title ends in the component
 * name and whose export name is the state; `docs` entries are ignored.
 */
export function storybookEntries(index: unknown): GalleryEntry[] {
  if (!isObject(index) || index.v !== 5 || !isObject(index.entries)) {
    throw new Error('Storybook index.json: expected { v: 5, entries }');
  }
  const out: GalleryEntry[] = [];
  for (const e of Object.values(index.entries)) {
    if (!isObject(e) || e.type !== 'story') continue;
    const { title, id } = e;
    const name = typeof e.exportName === 'string' ? e.exportName : e.name;
    if (typeof title !== 'string' || typeof name !== 'string' || typeof id !== 'string') {
      throw new Error(`Storybook index.json: a story entry has no title, name and id: ${JSON.stringify(e)}`);
    }
    out.push({ component: title.split('/').at(-1)!, state: stateOf(name), storyId: id });
  }
  return out;
}

function statesIndex(json: unknown, where: string): GalleryEntry[] {
  if (!isObject(json) || json.v !== 1 || !Array.isArray(json.entries)) throw new Error(`${where}: expected { v: 1, entries: [{ component, state }] }`);
  return json.entries.map((e: unknown) => {
    if (!isObject(e) || typeof e.component !== 'string' || typeof e.state !== 'string' || e.component === '' || e.state === '') {
      throw new Error(`${where}: an entry needs a component and a state: ${JSON.stringify(e)}`);
    }
    return { component: e.component, state: e.state };
  });
}

/**
 * The component states a gallery offers. states-route: the index the running app serves at `baseUrl`. storybook:
 * `<staticDir>/index.json` under `dir` (the package directory).
 */
export async function galleryEntries(g: GallerySpec, baseUrl: string | null, dir: string): Promise<GalleryEntry[]> {
  if (g.kind === 'storybook') {
    const file = `${g.staticDir}/index.json`;
    return storybookEntries(parseJson(await readTextSafe(dir, file), file));
  }
  if (baseUrl === null) throw new Error('a states-route gallery needs a base URL');
  const url = `${baseUrl}${g.index}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return statesIndex(parseJson(await res.text(), url), url);
}

/** The URL that renders one entry in one configuration. */
export function entryUrl(g: GallerySpec, baseUrl: string, e: GalleryEntry, c: RenderConfig): string {
  if (g.kind === 'storybook') {
    if (e.storyId === undefined) throw new Error(`${e.component}/${e.state}: a Storybook entry needs a story id`);
    const globals = `izzyBrand:${enc(c.brand)};izzyTheme:${enc(c.appearance)};izzyDir:${enc(c.direction)};locale:${enc(c.locale)}`;
    return `${baseUrl}/iframe.html?id=${enc(e.storyId)}&viewMode=story&globals=${globals}`;
  }
  const parts: Record<string, string> = {
    locale: c.locale, component: e.component, state: e.state, brand: c.brand, appearance: c.appearance, direction: c.direction,
  };
  return baseUrl + g.page.replace(/\{(locale|component|state|brand|appearance|direction)\}/g, (_m, k: string) => enc(parts[k]!));
}

/** A route template with `{locale}` filled and `?brand=&theme=&dir=` added. */
export function routeUrl(template: string, baseUrl: string, c: RenderConfig): string {
  const path = template.replaceAll('{locale}', enc(c.locale));
  const query = `brand=${enc(c.brand)}&theme=${enc(c.appearance)}&dir=${enc(c.direction)}`;
  return `${baseUrl}${path}${path.includes('?') ? '&' : '?'}${query}`;
}

/**
 * The entries that give a component and state no other entry gives, and those that share one (`Forms/Button` and
 * `Marketing/Button`, each with `Primary`). A unit id holds only the component and the state, so two entries there would
 * write each other's results: the caller makes each shared one an error, never an overwrite.
 */
export function splitCollisions(entries: GalleryEntry[]): { unique: GalleryEntry[]; collided: { component: string; state: string; entries: GalleryEntry[] }[] } {
  const by = new Map<string, GalleryEntry[]>();
  for (const e of entries) {
    const k = `${e.component}\0${e.state}`;
    by.set(k, [...(by.get(k) ?? []), e]);
  }
  const unique: GalleryEntry[] = [];
  const collided: { component: string; state: string; entries: GalleryEntry[] }[] = [];
  for (const same of by.values()) {
    if (same.length === 1) unique.push(same[0]!);
    else collided.push({ component: same[0]!.component, state: same[0]!.state, entries: same });
  }
  return { unique, collided };
}
