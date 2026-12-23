// Checks one built page of the web example against the fixture (site-copy.ts): every text and every destination of its
// HTML, before any script runs. What it can't judge it refuses. It proves where a value comes from, not that it sits in
// the right place; only a service card is held together, because the fixture relates its number, title and page.
import { Parser } from 'htmlparser2';
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';
import { sha256 } from '../../src/core/safe-fs.js';
import { LOCALES, type Fixture, type Locale } from './site-copy.js';

/** What the web pages may show, by hash: the fixture's entries of the web example's keys, per locale. */
export interface ProvenWeb {
  texts: Record<Locale, Set<string>>;
  links: Record<Locale, Set<string>>;
  /** The links of the services' own pages, which are links too. */
  servicePages: Record<Locale, Set<string>>;
  /** The hash of one key, for the values that belong together. */
  hashOf: (key: string, locale: Locale) => string | undefined;
  /** The year of the example's footer line (site.json), which the site takes from the clock. */
  year: string;
}

/** The footer line as the site holds it has `{year}` in it, so no page shows it as it is. */
const FOOTER_LINE = 'footer.copyright';

export function provenWeb(fixture: Fixture, webKeys: string[], year: string): ProvenWeb {
  const hashOf = (key: string, locale: Locale) => (Object.hasOwn(fixture.entries, key) ? fixture.entries[key]![locale].sha256 : undefined);
  const hashes = (locale: Locale, wanted: (key: string) => boolean) => new Set(webKeys.filter(wanted).flatMap((key) => hashOf(key, locale) ?? []));
  const isLink = (key: string) => key.startsWith('link.');
  const both = (wanted: (key: string) => boolean) => ({ en: hashes('en', wanted), fr: hashes('fr', wanted) });
  return { texts: both((key) => !isLink(key) && key !== FOOTER_LINE), links: both(isLink), servicePages: both((key) => key.startsWith('link.service.')), hashOf, year };
}

// ---- What HTML gives a reader.

/** Elements whose text stands on its own. Any other element is inline: its text joins its neighbours', as on the page. */
const BLOCK = new Set(
  `html head body title address article aside blockquote caption col colgroup dd details dialog div dl dt fieldset figcaption figure footer form
   h1 h2 h3 h4 h5 h6 header hgroup hr iframe legend li main menu nav noscript ol optgroup option p pre search section select summary table tbody td
   template textarea tfoot th thead tr ul video audio`.split(/\s+/),
);
/** Inline elements that are texts of their own when nothing but such elements stands beside them. */
const CONTROL = new Set(['a', 'button']);
const TEXT_ATTRIBUTES = [
  ...['alt', 'title', 'placeholder', 'label', 'abbr'],
  ...['label', 'placeholder', 'description', 'roledescription', 'valuetext', 'braillelabel', 'brailleroledescription'].map((a) => `aria-${a}`),
];
const VALUE_ELEMENTS = new Set(['input', 'button']);
/** `meta` names whose content is a setting; the content of any other name is judged as a text. */
const SETTING_META = new Set(['viewport', 'robots', 'color-scheme', 'theme-color', 'generator', 'referrer']);
const DESTINATIONS = ['href', 'xlink:href', 'src', 'action', 'formaction', 'poster', 'cite', 'data'];
const SCRIPT_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript']);

interface Frame {
  name: string;
  block: boolean;
  /** A control or a hidden element: a text of its own inside a run of inline content. */
  unit: 'control' | 'hidden' | null;
  /** `pre` and `textarea`: whitespace is part of the text. */
  keepsSpace: boolean;
}
interface Card {
  num?: string;
  title?: string;
  labels: string[];
}
interface Destination {
  value: string;
  element: string;
  card: Card | undefined;
}

const LINE_BREAK = '\0'; // a <br> until the whitespace is collapsed; HTML text never holds U+0000
/** The text as a browser shows it: runs of ASCII whitespace become one space, none at the ends. U+00A0 stays. */
const collapse = (text: string) => text.replace(/[ \t\n\r\f]+/g, ' ').replace(/^ | $/g, '');
const quoted = (text: string) => JSON.stringify(text);

/** What the page shows or opens that the fixture does not prove, one line each, and the addresses outside the page's site. */
export function pageProblems(html: string, route: string, proven: ProvenWeb, files: ReadonlySet<string>): { problems: string[]; links: string[] } {
  const problems: string[] = [];
  const problem = (what: string) => problems.push(`${route}: ${what}`);
  // the locale is the route's: /<locale>/..., and the source locale for the pages at the root
  const locale = (/^\/([^/]+)\//.exec(route)?.[1] ?? 'en') as Locale;
  if (!LOCALES.includes(locale)) return { problems: [`${route}: not a route of ${LOCALES.join(' or ')}`], links: [] };
  const hasText = (text: string) => proven.texts[locale].has(sha256(text));
  const gallery = /\/izzy-ds\/states\/(\w+)\/([\w-]+)\/index\.html$/.exec(route);

  const stack: Frame[] = [];
  let run: { text: string; unit: Frame | null }[] = [];
  let raw: { name: string; text: string } | null = null; // inside <script> or <style>
  const cards: Card[] = []; // the open <article>s
  const destinations: Destination[] = [];
  const ids = new Set<string>();
  let base: string | undefined;
  const card = () => cards.at(-1);

  const text = (value: string, element: string) => {
    if (/^h[1-6]$/.test(element) && card() !== undefined) card()!.title ??= value;
    if (/^\d{3}$/.test(value) && card() !== undefined) card()!.num ??= value;
    if (hasText(value)) return;
    if (element === 'title' && gallery !== null && value === `${gallery[1]} · ${gallery[2]}`) return; // the kit's own title of a gallery page
    const inFooter = stack.some((f) => f.name === 'footer');
    if (inFooter && value.includes(proven.year) && sha256(value.replace(proven.year, '{year}')) === proven.hashOf(FOOTER_LINE, locale)) return;
    problem(`<${element}> ${quoted(value)} is not a text of the site in ${locale}`);
  };

  /** Ends a run of inline content. */
  const flush = () => {
    const pieces = run;
    run = [];
    if (pieces.length === 0) return;
    const block = stack.findLast((f) => f.block);
    const keepsSpace = stack.some((f) => f.keepsSpace);
    const emit = (parts: typeof pieces, element: string) => {
      const joined = parts.map((p) => p.text).join('');
      const value = (keepsSpace ? joined.replace(/^\n/, '') : collapse(joined)).replaceAll(LINE_BREAK, '\n');
      if (/[^ \t\n\r\f]/.test(value)) text(value, element);
    };
    const units = [...new Set(pieces.map((p) => p.unit))];
    for (const unit of units) if (unit?.unit === 'hidden') emit(pieces.filter((p) => p.unit === unit), unit.name);
    const visible = pieces.filter((p) => p.unit?.unit !== 'hidden');
    // text beside a control reads as one with it; controls with nothing between them are a text each
    if (visible.some((p) => p.unit === null && collapse(p.text) !== '')) emit(visible, block?.name ?? 'html');
    else for (const unit of units) if (unit?.unit === 'control') emit(visible.filter((p) => p.unit === unit), unit.name);
  };

  const attribute = (value: string | undefined, element: string, name: string) => {
    if (value === undefined || value.trim() === '' || hasText(value)) return;
    if (element === 'a' && name === 'aria-label' && card() !== undefined) card()!.labels.push(value); // judged with its card
    else problem(`<${element} ${name}> ${quoted(value)} is not a text of the site in ${locale}`);
  };

  const parser = new Parser({
    onopentag(name, attributes) {
      const block = BLOCK.has(name);
      if (block) flush();
      const unit = Object.hasOwn(attributes, 'hidden') ? 'hidden' : CONTROL.has(name) ? 'control' : null;
      stack.push({ name, block, unit, keepsSpace: name === 'pre' || name === 'textarea' });
      if (name === 'article') cards.push({ labels: [] });
      if (name === 'br') run.push({ text: LINE_BREAK, unit: null });
      if (name === 'script' || name === 'style') raw = { name, text: '' };
      if (name === 'script' && !SCRIPT_TYPES.has((attributes.type ?? '').trim().toLowerCase())) problem(`<script type="${attributes.type}"> is not read, so nothing proves it`);
      if (name === 'html' && attributes.lang !== locale) problem(`lang is ${quoted(attributes.lang ?? '')}, the route is ${locale}`);
      if (attributes.id) ids.add(attributes.id);

      for (const a of TEXT_ATTRIBUTES) attribute(attributes[a], name, a);
      if (VALUE_ELEMENTS.has(name)) attribute(attributes.value, name, 'value');
      if (Object.hasOwn(attributes, 'srcdoc')) problem(`<${name} srcdoc> is a page of its own, which is not read`);
      const to = (value: string | undefined, element = name) => {
        if (value !== undefined) destinations.push({ value, element, card: name === 'a' ? card() : undefined });
      };
      if (name === 'base') base ??= attributes.href;
      else for (const a of DESTINATIONS) to(attributes[a]);
      for (const url of (attributes.ping ?? '').split(/\s+/)) if (url !== '') to(url);
      for (const a of ['srcset', 'imagesrcset']) for (const m of (attributes[a] ?? '').matchAll(/([^\s,]\S*[^\s,]|[^\s,])(?:\s+[^\s,]+)?\s*(?:,|$)/g)) to(m[1]);
      if (name === 'meta') {
        const equiv = attributes['http-equiv']?.toLowerCase();
        const named = (attributes.name ?? attributes.property ?? attributes.itemprop)?.toLowerCase();
        if (equiv === 'refresh') to(/^[\s\d.]*[;,]?\s*(?:url\s*=\s*)?(["']?)(.*?)\1\s*$/i.exec(attributes.content ?? '')?.[2] || undefined);
        else if (named !== undefined && !SETTING_META.has(named)) attribute(attributes.content, `meta ${named}`, 'content');
      }
    },
    ontext(data) {
      if (raw !== null) raw.text += data;
      else {
        const top = stack.findLastIndex((f) => f.block || f.unit !== null);
        run.push({ text: data, unit: top >= 0 && stack[top]!.unit !== null ? stack[top]! : null });
      }
    },
    onclosetag(name) {
      if (raw !== null) {
        if (raw.name === 'style') for (const p of cssProblems(raw.text, proven)) problem(p);
        raw = null;
      }
      if (BLOCK.has(name)) flush();
      stack.pop();
      if (name === 'article') closeCard(cards.pop()!);
    },
  });

  function closeCard({ num, title, labels }: Card): void {
    if (num !== undefined && (title === undefined || sha256(title) !== proven.hashOf(`service.${num}.title`, locale))) problem(`card ${num} has the title ${quoted(title ?? '')}, not its own`);
    // a card's link may be named by the site's link text and the card's own title, which tells twelve links apart
    for (const label of labels) {
      const suffix = ` ${title}`;
      const named = title !== undefined && label.endsWith(suffix) && sha256(label.slice(0, -suffix.length)) === proven.hashOf('accordion.viewDetails', locale);
      if (!named) problem(`<a aria-label> ${quoted(label)} is not a text of the site in ${locale}`);
    }
  }
  parser.end(html);
  flush();

  // ---- The destinations, once the base and every id are known.
  const page = new URL(route.replace(/index\.html$/, ''), 'https://page.invalid');
  const resolve = (value: string, from: URL) => (URL.canParse(value, from.href) ? new URL(value, from) : null);
  const links: string[] = [];
  /** True when the address is of this page's own site; an outside one must be in the fixture. */
  const isLocal = (url: URL, value: string): boolean => {
    if (url.origin === page.origin) return true;
    if (url.protocol !== 'https:' && url.protocol !== 'mailto:') problem(`${quoted(value)}: the scheme ${url.protocol} is not allowed`);
    else if (!proven.links[locale].has(sha256(url.href))) problem(`${url.href} is not a link of the site in ${locale}`);
    else links.push(url.href);
    return false;
  };
  const effective = base === undefined ? page : resolve(base, page);
  if (effective === null) problem(`<base> ${quoted(base!)} is not an address`);
  if (effective === null || (base !== undefined && !isLocal(effective, base))) return { problems, links };

  const isBuilt = (pathname: string) => {
    const file = decodeURIComponent(pathname);
    return file.endsWith('/') ? files.has(`${file}index.html`) : files.has(file) || files.has(`${file}/index.html`) || files.has(`${file}.html`);
  };
  for (const { value, element, card: owner } of destinations) {
    const url = resolve(value, effective);
    if (url === null) {
      problem(`<${element}> ${quoted(value)} is not an address`);
      continue;
    }
    const before = problems.length;
    if (isLocal(url, value)) {
      if (url.pathname !== page.pathname || url.search !== page.search) {
        if (!isBuilt(url.pathname)) problem(`${url.pathname} is not in the built output`);
        else if (url.hash !== '') problem(`${url.pathname}${url.hash} is a place in another page, which is not read`);
      } else if (url.hash.length > 1 && !ids.has(decodeURIComponent(url.hash.slice(1)))) problem(`${url.hash} is not in the page`);
    }
    if (problems.length > before) continue;
    // a service card opens its own service, and no other link opens one
    if (owner?.num !== undefined) {
      if (sha256(url.href) !== proven.hashOf(`link.service.${owner.num}`, locale)) problem(`card ${owner.num} links to ${url.href}, not to its own page`);
    } else if (proven.servicePages[locale].has(sha256(url.href))) problem(`${url.href} is a service page outside its card`);
  }
  return { problems, links };
}

// ---- Texts a stylesheet adds.

const unescape = (css: string) => css.replace(/\\(?:([0-9a-f]{1,6})\s?|\n|([^]))/gi, (_all, hex?: string, char?: string) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : (char ?? '')));

/** The strings of `content` that hold a letter or a digit and are no text of the site, and the values it takes from elsewhere. */
export function cssProblems(css: string, proven: ProvenWeb): string[] {
  const problems: string[] = [];
  postcss.parse(css).walkDecls(/^content$/i, ({ value }) => {
    for (const node of valueParser(value).nodes) {
      if (node.type === 'function' && !/^counters?$/i.test(node.value)) problems.push(`content: ${valueParser.stringify(node)} is not read (${node.value}(), so nothing proves it`);
      if (node.type !== 'string') continue;
      const text = unescape(node.value);
      if (/[\p{L}\p{N}]/u.test(text) && !LOCALES.some((l) => proven.texts[l].has(sha256(text)))) problems.push(`content: ${quoted(text)} is not a text of the site`);
    }
  });
  return problems;
}
