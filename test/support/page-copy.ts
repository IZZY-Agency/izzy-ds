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
/** Input types whose `value` nobody sees; the value of any other type, known or not, is a text. */
const UNSEEN_VALUE = new Set(['hidden', 'checkbox', 'radio', 'file', 'image']);
/** Input types that show the browser's own label, a text of no site, unless this attribute holds one. */
const LABEL_OF: Record<string, string> = { submit: 'value', reset: 'value', image: 'alt' };
/** `meta` names whose content is a setting; the content of any other name is judged as a text. */
const SETTING_META = new Set(['viewport', 'robots', 'color-scheme', 'theme-color', 'generator', 'referrer']);
const DESTINATIONS = ['href', 'xlink:href', 'src', 'action', 'formaction', 'poster', 'cite', 'data'];
const SCRIPT_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript']);

interface Frame {
  name: string;
  block: boolean;
  /** A control or a hidden element: a text of its own inside a run of inline content. */
  unit: 'control' | 'hidden' | null;
  /** Hidden from the eye or from assistive technology. */
  hidden: boolean;
  /** `pre` and `textarea`: whitespace is part of the text. */
  keepsSpace: boolean;
}
/** A number, title or link of a service card. */
interface Part {
  text: string;
  /** In the element the example's card has for it, and in nothing hidden, from the eye or from assistive technology. */
  shown: boolean;
}
interface CardLink extends Part {
  /** Its own name, when that is no text of the site. */
  label?: string;
  /** The proven address it opens. */
  opens?: string;
}
/** An `<article class="card">`, as web/src/components/Card.astro writes it. */
interface Card {
  numbers: Part[];
  /** The texts of three digits anywhere in it, so a second number is found in any element. */
  digits: number;
  titles: Part[];
  links: CardLink[];
}
interface Destination {
  value: string;
  element: string;
  /** The card's link whose `href` it is. */
  link: CardLink | undefined;
}

const LINE_BREAK = '\0'; // a <br> until the whitespace is collapsed; HTML text never holds U+0000
/** The text as a browser shows it: runs of ASCII whitespace become one space, none at the ends. U+00A0 stays. */
const SPACE = /[ \t\n\r\f]+/;
const collapse = (text: string) => text.replace(/[ \t\n\r\f]+/g, ' ').replace(/^ | $/g, '');
const quoted = (text: string) => JSON.stringify(text);
const classes = (attributes: Record<string, string>) => (attributes.class ?? '').split(SPACE);
const isHidden = (attributes: Record<string, string>) => Object.hasOwn(attributes, 'hidden') || attributes['aria-hidden']?.toLowerCase() === 'true';

/** The addresses of a `srcset`, split as HTML does: on ASCII whitespace and commas. Null when a candidate is not an address with at most one descriptor. */
function srcsetUrls(value: string): string[] | null {
  const urls: string[] = [];
  let rest = value.replace(/^[ \t\n\r\f]+/, '');
  while (rest !== '') {
    // an address runs to the next space; a comma at its end closes the candidate, one inside it belongs to it
    const url = /^[^ \t\n\r\f]+/.exec(rest)![0];
    rest = rest.slice(url.length);
    const closed = url.endsWith(',');
    const descriptor = closed ? '' : /^[^,]*/.exec(rest)![0];
    const address = closed ? url.slice(0, -1) : url;
    if (address === '' || /^,|,$/.test(address) || !/^[ \t\n\r\f]*(?:(?:\d+w|\d+(?:\.\d+)?x)[ \t\n\r\f]*)?$/.test(descriptor)) return null;
    urls.push(address);
    const comma = closed || rest.length > descriptor.length;
    rest = rest.slice(closed ? 0 : descriptor.length + 1).replace(/^[ \t\n\r\f]+/, '');
    if (comma && rest === '') return null;
  }
  return urls;
}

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
  const articles: { card: Card | null; depth: number }[] = []; // the open <article>s, and where each is in the stack
  const cards: Card[] = [];
  const parts: { part: Part; depth: number }[] = []; // the open parts of cards, which collect their text
  const destinations: Destination[] = [];
  const ids = new Set<string>();
  const card = () => articles.at(-1)?.card ?? undefined;

  const text = (value: string, element: string) => {
    if (/^\d{3}$/.test(value) && card() !== undefined) card()!.digits++;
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
    problem(`<${element} ${name}> ${quoted(value)} is not a text of the site in ${locale}`);
  };

  /** Notes a number, a title or a link of the open card, and gives back a link. */
  const partOfCard = (name: string, attributes: Record<string, string>): CardLink | undefined => {
    const open = card();
    if (open === undefined) return undefined;
    const has = (c: string) => classes(attributes).includes(c);
    const note = <T extends Part>(list: T[], part: T): T => {
      list.push(part);
      parts.push({ part, depth: stack.length });
      return part;
    };
    const shown = !stack.slice(articles.at(-1)!.depth).some((f) => f.hidden);
    if (has('num')) note(open.numbers, { text: '', shown });
    if (/^h[1-6]$/.test(name)) note(open.titles, { text: '', shown: shown && has('title') });
    return name === 'a' ? note<CardLink>(open.links, { text: '', shown: shown && has('link') }) : undefined;
  };

  const parser = new Parser({
    onopentag(name, attributes) {
      const block = BLOCK.has(name);
      if (block) flush();
      const unit = Object.hasOwn(attributes, 'hidden') ? 'hidden' : CONTROL.has(name) ? 'control' : null;
      stack.push({ name, block, unit, hidden: isHidden(attributes), keepsSpace: name === 'pre' || name === 'textarea' });
      if (name === 'article') {
        const opened: Card | null = classes(attributes).includes('card') ? { numbers: [], digits: 0, titles: [], links: [] } : null;
        if (opened !== null) cards.push(opened);
        articles.push({ card: opened, depth: stack.length });
      }
      const link = partOfCard(name, attributes);
      if (name === 'br') run.push({ text: LINE_BREAK, unit: null });
      if (name === 'script' || name === 'style') raw = { name, text: '' };
      if (name === 'script' && !SCRIPT_TYPES.has((attributes.type ?? '').trim().toLowerCase())) problem(`<script type="${attributes.type}"> is not read, so nothing proves it`);
      if (name === 'html' && attributes.lang !== locale) problem(`lang is ${quoted(attributes.lang ?? '')}, the route is ${locale}`);
      if (attributes.id) ids.add(attributes.id);

      for (const a of TEXT_ATTRIBUTES) {
        const value = attributes[a];
        if (link !== undefined && a === 'aria-label' && value !== undefined && value.trim() !== '' && !hasText(value)) link.label = value; // judged with its card
        else attribute(value, name, a);
      }
      if (name === 'button') attribute(attributes.value, name, 'value');
      if (name === 'input') {
        const type = (attributes.type ?? '').toLowerCase();
        if (!UNSEEN_VALUE.has(type)) attribute(attributes.value, name, 'value');
        if (Object.hasOwn(LABEL_OF, type) && (attributes[LABEL_OF[type]!] ?? '').trim() === '') problem(`<input type="${type}"> has no label of its own (${LABEL_OF[type]}), so the browser shows one`);
      }
      if (name === 'text' || name === 'tspan') problem(`<${name}> is text inside an SVG, a form that is not read`);
      if (name === 'base') problem('<base> moves every address of the page, a form that is not read');
      if (Object.hasOwn(attributes, 'srcdoc')) problem(`<${name} srcdoc> is a page of its own, which is not read`);
      const to = (value: string | undefined, opener?: CardLink) => {
        if (value !== undefined) destinations.push({ value, element: name, link: opener });
      };
      if (name !== 'base') for (const a of DESTINATIONS) to(attributes[a], a === 'href' ? link : undefined);
      for (const url of (attributes.ping ?? '').split(SPACE)) if (url !== '') to(url);
      for (const a of ['srcset', 'imagesrcset']) {
        const urls = srcsetUrls(attributes[a] ?? '');
        if (urls === null) problem(`<${name} ${a}> ${quoted(attributes[a]!)} is not read: a candidate is an address and at most one width or density`);
        else for (const url of urls) to(url);
      }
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
        for (const { part } of parts) part.text += data;
        run.push({ text: data, unit: top >= 0 && stack[top]!.unit !== null ? stack[top]! : null });
      }
    },
    onclosetag(name) {
      if (raw !== null) {
        if (raw.name === 'style') for (const p of cssProblems(raw.text)) problem(p);
        raw = null;
      }
      if (BLOCK.has(name)) flush();
      while (parts.length > 0 && parts.at(-1)!.depth >= stack.length) parts.pop();
      stack.pop();
      if (name === 'article') articles.pop();
    },
  });

  parser.end(html);
  flush();

  // ---- The destinations, once every id is known.
  const page = new URL(route.replace(/index\.html$/, ''), 'https://page.invalid');
  const links: string[] = [];
  /** An address with a scheme or a host of its own, by how it is written (as a browser reads it: no tab or line break, a backslash is a slash). It must be in the fixture, whatever it resolves to. */
  const isOutward = (value: string) => /^(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/i.test(value.replace(/[\t\n\r]/g, '').replace(/^[\0- ]+/, ''));
  const judgeOutward = (url: URL, value: string) => {
    if (url.protocol !== 'https:' && url.protocol !== 'mailto:') problem(`${quoted(value)}: the scheme ${url.protocol} is not allowed`);
    else if (!proven.links[locale].has(sha256(url.href))) problem(`${url.href} is not a link of the site in ${locale}`);
    else links.push(url.href);
  };

  const isBuilt = (pathname: string) => {
    const file = decodeURIComponent(pathname);
    return file.endsWith('/') ? files.has(`${file}index.html`) : files.has(file) || files.has(`${file}/index.html`) || files.has(`${file}.html`);
  };
  for (const { value, element, link } of destinations) {
    if (!URL.canParse(value, page.href)) {
      problem(`<${element}> ${quoted(value)} is not an address`);
      continue;
    }
    const url = new URL(value, page);
    const before = problems.length;
    if (isOutward(value) || url.origin !== page.origin) judgeOutward(url, value);
    else if (url.pathname !== page.pathname || url.search !== page.search) {
      if (!isBuilt(url.pathname)) problem(`${url.pathname} is not in the built output`);
      else if (url.hash !== '') problem(`${url.pathname}${url.hash} is a place in another page, which is not read`);
    } else if (url.hash.length > 1 && !ids.has(decodeURIComponent(url.hash.slice(1)))) problem(`${url.hash} is not in the page`);
    if (problems.length > before) continue;
    // a service card opens its own service, and no other link opens one
    if (link !== undefined) link.opens = url.href;
    else if (proven.servicePages[locale].has(sha256(url.href))) problem(`${url.href} is a service page outside its card`);
  }

  // ---- The service cards, once their links are judged: one number, one title and one link, of the same service.
  for (const { numbers, digits, titles, links: anchors } of cards) {
    const before = problems.length;
    const one = (what: string, found: Part[], count = found.length) => {
      if (count > 1) problem(`a card has ${count} ${what}s, not one`);
      else if (!found[0]?.shown) problem(`a card has no ${what} that is shown, in the element of the example's card`);
    };
    one('number', numbers, Math.max(numbers.length, digits));
    one('title', titles);
    one('link', anchors);
    if (problems.length > before) continue;
    const num = collapse(numbers[0]!.text);
    const title = collapse(titles[0]!.text);
    const { opens, label } = anchors[0]!;
    if (sha256(title) !== proven.hashOf(`service.${num}.title`, locale)) problem(`card ${num} has the title ${quoted(title)}, not its own`);
    if (opens === undefined || sha256(opens) !== proven.hashOf(`link.service.${num}`, locale)) problem(`card ${num} links to ${opens ?? 'nothing'}, not to its own page`);
    if (label === undefined || problems.length > before) continue;
    // this link, now known to open the card's own service, may be named by the site's link text and the card's title, which tells twelve links apart
    const suffix = ` ${title}`;
    if (!label.endsWith(suffix) || sha256(label.slice(0, -suffix.length)) !== proven.hashOf('accordion.viewDetails', locale)) problem(`<a aria-label> ${quoted(label)} is not a text of the site in ${locale}`);
  }
  return { problems, links };
}

// ---- Texts a stylesheet adds.

const unescape = (css: string) =>
  css.replace(/\\(?:([0-9a-f]{1,6})\s?|\n|([^]))/gi, (_all, hex?: string, char?: string) => (hex ? String.fromCodePoint(parseInt(hex, 16) > 0x10ffff ? 0xfffd : parseInt(hex, 16)) : (char ?? '')));
/** The properties that show a string of their value. */
const SHOWS_TEXT = /^(?:content|quotes|list-style|list-style-type)$/i;

/** What a stylesheet may add to a page as text, one line each: a string with a letter or a digit, proven or not; a value from elsewhere (attr(), counter(), var()); a property name with an escape, which hides the property. The example has only empty strings. */
export function cssProblems(css: string): string[] {
  const problems: string[] = [];
  postcss.parse(css).walkDecls(({ prop, value }) => {
    if (prop.includes('\\')) problems.push(`the property ${prop} has an escape in its name, which is not read`);
    if (!SHOWS_TEXT.test(prop)) return;
    for (const node of valueParser(value).nodes) {
      if (node.type === 'function') problems.push(`${prop}: ${valueParser.stringify(node)} is not read (${node.value}(), so nothing proves it`);
      if (node.type === 'string' && /[\p{L}\p{N}]/u.test(unescape(node.value))) problems.push(`${prop}: ${quoted(unescape(node.value))} is a text in a stylesheet, which is not read`);
    }
  });
  return problems;
}
