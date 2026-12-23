// The checker of one built page (page-copy.ts). The markup is test input; the texts and links in it are the site's own
// unless the case is about one that is not. No Astro build: izzy-site.slow.test.ts runs the same checker on the build.
import { describe, expect, it } from 'vitest';
import { EXAMPLE, webCopy } from './example-copy.js';
import { cssProblems, pageProblems, provenWeb } from './page-copy.js';
import { readFixture } from './site-copy.js';

const proven = provenWeb(readFixture(), webCopy(EXAMPLE).map((s) => s.key), '2026');
const FILES = new Set(['/en/services/index.html', '/fr/services/index.html', '/en/izzy-ds/states/TextField/default/index.html', '/_astro/Logo.svg']);

const page = (body: string, { lang = 'en', head = '<title>PAGE NOT FOUND</title>' } = {}) => `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;
const check = (body: string, route = '/en/services/index.html', options = {}) => pageProblems(page(body, options), route, proven, FILES).problems;
const card = (num: string, title: string, slug: string, label = `VIEW DETAILS ${title}`) =>
  `<article class="card"><span class="num">${num}</span><h2 class="title">${title}</h2><a class="link" href="https://izzy.agency/en/services/${slug}/" aria-label="${label}">VIEW DETAILS</a></article>`;

describe('texts', () => {
  it.each([
    ['a proven text', '<h1>BLOG</h1>'],
    ['indentation around it, and inline markup in it', '<h1>\n  Everything you need from\n  <b>pitch</b> to production.\n</h1>'],
    ['entities', '<p>AI Security &amp; Code Hardening</p>'],
    ['controls side by side', '<div><a href="#x" id="x">BLOG</a><button>ABOUT</button><span hidden>Switch to English</span></div>'],
    ["the footer line with the example's year", '<footer><p>© 2026 izzy.agency</p></footer>'],
    ['empty and numeric attributes', '<img alt="" width="129" src="/_astro/Logo.svg"><input type="text">'],
  ])('accepts %s', (_what, body) => {
    expect(check(body)).toEqual([]);
  });

  it.each([
    ["a text that is not the site's", '<h1>Everything</h1>', '<h1> "Everything"'],
    ['two proven texts in one heading', '<h1>BLOG BLOG</h1>', '<h1> "BLOG BLOG"'],
    ['inline markup that joins two', '<p>BLOG<b>BLOG</b></p>', '<p> "BLOGBLOG"'],
    ['a link that continues a text', '<p>BLOG<a href="#x" id="x">BLOG</a></p>', '<p> "BLOGBLOG"'],
    ['a line break in a text', '<p>BLOG<br>BLOG</p>', '<p> "BLOG\\nBLOG"'],
    ['non-breaking spaces', '<p>&nbsp;BLOG&nbsp;</p>', '<p> "\u00a0BLOG\u00a0"'],
    ['spaces in a pre', '<pre> BLOG</pre>', '<pre> " BLOG"'],
    ['spaces in a textarea', '<textarea>BLOG  </textarea>', '<textarea> "BLOG  "'],
    ['a text of the iOS app only', '<h1>Capabilities</h1>', '<h1> "Capabilities"'],
    ['a text of the other locale', '<p>PAGE INTROUVABLE</p>', '<p> "PAGE INTROUVABLE"'],
    ['a link as text', '<p>https://izzy.agency/en/contact/</p>', '<p> "https://izzy.agency/en/contact/"'],
    ['the footer line outside the footer', '<p>© 2026 izzy.agency</p>', '<p> "© 2026 izzy.agency"'],
    ['another year', '<footer><p>© 2025 izzy.agency</p></footer>', '<p> "© 2025 izzy.agency"'],
    ['text without an element of its own', 'Everything', '<body> "Everything"'],
    ['a text in a noscript', '<noscript>Everything</noscript>', '<noscript> "Everything"'],
    ['an option', '<select><option>Everything</option></select>', '<option> "Everything"'],
    ['a document in an attribute', '<iframe srcdoc="Everything"></iframe>', '<iframe srcdoc>'],
    ['structured data', '<script type="application/ld+json">{"name":"Everything"}</script>', '<script type="application/ld+json">'],
  ])('refuses %s', (_what, body, found) => {
    expect(check(body)).toEqual([expect.stringContaining(found)]);
  });

  const field = (attributes: string) => `<div class="field"><label for="email">Email</label><input id="email" type="email" placeholder="you@company.com" ${attributes}></div>`;
  it.each([
    ['value', field('value="jane@company.com"')],
    ['aria-label', field('aria-label="Your email"')],
    ['placeholder', field('').replace('you@company.com', 'me@company.com')],
    ...['aria-placeholder', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'aria-braillelabel', 'aria-brailleroledescription', 'title'].map((a) => [a, field(`${a}="Everything"`)]),
    ['alt', '<img alt="Everything" src="/_astro/Logo.svg">'],
    ['label', '<select><optgroup label="Everything"></optgroup></select>'],
    ['label', '<video><track label="Everything"></video>'],
  ] as [string, string][])('refuses an unproven %s', (attribute, body) => {
    expect(check(body, '/en/izzy-ds/states/TextField/default/index.html')).toEqual([expect.stringContaining(` ${attribute}> "`)]);
  });

  // review 2 of #185
  it.each([
    ['a hidden input, whose value nobody sees', '<input type="hidden" value="contact">'],
    ['a checkbox, whose value nobody sees', '<input type="checkbox" value="contact">'],
    ['a submit input with a proven label', '<input type="submit" value="BLOG">'],
    ['a reset input with a proven label', '<input type="RESET" value="BLOG">'],
    ['an image input with a proven label', '<input type="image" alt="BLOG" src="/_astro/Logo.svg">'],
  ])('accepts %s', (_what, body) => {
    expect(check(body)).toEqual([]);
  });

  it.each([
    ['a submit input with the label of the browser', '<input type="submit">', '<input type="submit"> has no label of its own'],
    ['a reset input with the label of the browser', '<input type="Reset">', '<input type="reset"> has no label of its own'],
    ['an empty label', '<input type="submit" value=" ">', '<input type="submit"> has no label of its own'],
    ['an image input with the label of the browser', '<input type="image" value="BLOG" src="/_astro/Logo.svg">', '<input type="image"> has no label of its own'],
    ['a submit input with an unproven label', '<input type="submit" value="Everything">', '<input value> "Everything"'],
    ['the value of a text input', '<input value="Everything">', '<input value> "Everything"'],
    ['the value of an input of an unknown type', '<input type="everything" value="Everything">', '<input value> "Everything"'],
    ['SVG text', '<svg><text y="10">BLOG</text></svg>', '<text> is text inside an SVG, a form that is not read'],
    ['an SVG text span', '<svg><tspan>BLOG</tspan></svg>', '<tspan> is text inside an SVG, a form that is not read'],
  ])('refuses %s', (_what, body, found) => {
    expect(check(body)).toEqual([expect.stringContaining(found)]);
  });

  it('refuses SVG texts at two places as the form, whatever they read as together', () => {
    const problems = check('<svg><text y="10">BLOG</text><text y="30">ABOUT</text></svg>');
    expect(problems.filter((p) => p.includes('<text> is text inside an SVG'))).toHaveLength(2);
  });

  it('refuses an unproven meta text, and one whose name it does not know', () => {
    for (const name of ['name="description"', 'name="application-name"', 'property="og:title"', 'name="twitter:description"', 'name="anything"']) {
      expect(check('', undefined, { head: `<meta ${name} content="Everything">` }), name).toEqual([expect.stringContaining('content> "Everything"')]);
    }
    expect(check('', undefined, { head: '<meta name="viewport" content="width=device-width">' })).toEqual([]);
  });

  it("takes the kit's own title for a gallery page's <title> only", () => {
    const route = '/en/izzy-ds/states/TextField/default/index.html';
    expect(check('', route, { head: '<title>TextField · default</title>' })).toEqual([]);
    expect(check('<p>TextField · default</p>', route)).toEqual([expect.stringContaining('<p> "TextField · default"')]);
    expect(check('', undefined, { head: '<title>TextField · default</title>' })).toHaveLength(1);
  });

  it('takes the locale from the route: a page of another language is refused', () => {
    expect(check('<p>PAGE INTROUVABLE</p>', '/fr/services/index.html', { lang: 'en', head: '' })).toEqual([expect.stringContaining('lang is "en", the route is fr')]);
  });
});

describe('service cards', () => {
  it('accepts a card with its own page, and its link named by its text and its title', () => {
    expect(check(card('001', 'Corporate AI Training', 'ai-training') + card('002', 'Agent Readiness Audit', 'agent-readiness-audit'))).toEqual([]);
  });

  it.each([
    ['the page of another service', card('001', 'Corporate AI Training', 'agent-readiness-audit'), 'card 001 links to https://izzy.agency/en/services/agent-readiness-audit/'],
    ['the title of another service', card('001', 'Agent Readiness Audit', 'ai-training'), 'card 001 has the title "Agent Readiness Audit"'],
    ['a link named after another service', card('001', 'Corporate AI Training', 'ai-training', 'VIEW DETAILS Agent Readiness Audit'), 'aria-label> "VIEW DETAILS Agent Readiness Audit"'],
    ['a link named by two other texts', card('001', 'Corporate AI Training', 'ai-training', 'BLOG BLOG'), 'aria-label> "BLOG BLOG"'],
    // review 2 of #185
    ['a hidden number before the one shown', card('002', 'Corporate AI Training', 'ai-training').replace('<span', '<span hidden>001</span><span'), 'a card has 2 numbers'],
    ['a number that is hidden', card('001', 'Corporate AI Training', 'ai-training').replace('<span', '<span hidden'), 'a card has no number that is shown'],
    ['a number kept from assistive technology', card('001', 'Corporate AI Training', 'ai-training').replace('<span', '<span aria-hidden="true"'), 'a card has no number that is shown'],
    ['a number out of its element', card('001', 'Corporate AI Training', 'ai-training').replace(' class="num"', ''), 'a card has no number that is shown'],
    ['a second number out of its element', card('001', 'Corporate AI Training', 'ai-training').replace('<h2', '<p>002</p><h2'), 'a card has 2 numbers'],
    ['no number', card('001', 'Corporate AI Training', 'ai-training').replace(/<span.*<\/span>/, ''), 'a card has no number'],
    ['no title', card('001', 'Corporate AI Training', 'ai-training').replace(/<h2.*<\/h2>/, '<p></p>'), 'a card has no title'],
    ['two titles', card('001', 'Corporate AI Training', 'ai-training').replace('<h2', '<h3>BLOG</h3><h2'), 'a card has 2 titles'],
    ['a title inside a hidden element', card('001', 'Corporate AI Training', 'ai-training').replace(/<h2.*<\/h2>/, '<div hidden>$&</div>'), 'a card has no title that is shown'],
    ['no link', card('001', 'Corporate AI Training', 'ai-training').replace(/<a .*<\/a>/, ''), 'a card has no link'],
    ['a link that opens nothing', card('001', 'Corporate AI Training', 'ai-training').replace(/ href="[^"]*"/, ''), 'card 001 links to nothing'],
    ['two links', card('001', 'Corporate AI Training', 'ai-training').replace('</article>', '<p><a href="/en/services/">BLOG</a></p></article>'), 'a card has 2 links'],
    ['the joined label in an article that is no card', '<article><h2>BLOG</h2><a href="/en/services/" aria-label="VIEW DETAILS BLOG">VIEW DETAILS</a></article>', 'aria-label> "VIEW DETAILS BLOG"'],
    ['the joined label in a card without a number', '<article class="card"><h2 class="title">BLOG</h2><a class="link" href="/en/services/" aria-label="VIEW DETAILS BLOG">VIEW DETAILS</a></article>', 'a card has no number'],
    ['a service page in an article that is no card', card('001', 'Corporate AI Training', 'ai-training', 'VIEW DETAILS').replace(' class="card"', ''), 'https://izzy.agency/en/services/ai-training/ is a service page outside its card'],
    ['a service page outside a card', '<a href="https://izzy.agency/en/services/ai-training/">BLOG</a>', 'https://izzy.agency/en/services/ai-training/ is a service page outside its card'],
  ])('refuses %s', (_what, body, found) => {
    expect(check(body)).toEqual([expect.stringContaining(found)]);
  });
});

describe('destinations', () => {
  it.each([
    ['a proven link', '<a href="https://izzy.agency/en/contact/">BLOG</a>'],
    ['the same link in another spelling', '<a href="HTTPS://izzy.agency:443/en/x/../contact/">BLOG</a>'],
    ['a relative path', '<a href="../../fr/services/">BLOG</a>'],
    ['a fragment', '<a href="#main">BLOG</a><main id="main"></main>'],
    ['a file', '<img src="/_astro/Logo.svg" srcset="/_astro/Logo.svg 1x, ../../_astro/Logo.svg 2x" alt="">'],
    ['a refresh', '<meta http-equiv="refresh" content="0;url=/en/services/">'],
  ])('accepts %s', (_what, body) => {
    expect(check(body)).toEqual([]);
  });

  it.each([
    ['another page of the site', '<a href="https://izzy.agency/en/jobs/">BLOG</a>', 'https://izzy.agency/en/jobs/ is not a link'],
    ['a protocol-relative link', '<a href="//izzy.example/">BLOG</a>', 'https://izzy.example/ is not a link'],
    ['a link of the other locale', '<a href="https://izzy.agency/fr/contactez-nous/">BLOG</a>', 'https://izzy.agency/fr/contactez-nous/ is not a link'],
    ['mailto:', '<a href="mailto:jane@izzy.example">BLOG</a>', 'mailto:jane@izzy.example is not a link'],
    ['data:', '<a href="data:text/html,Everything">BLOG</a>', 'the scheme data:'],
    ['javascript:', '<a href="javascript:void 0">BLOG</a>', 'the scheme javascript:'],
    ['http:', '<a href="http://izzy.agency/en/contact/">BLOG</a>', 'the scheme http:'],
    ['a page that is not built', '<a href="../jobs/">BLOG</a>', '/en/jobs/ is not in the built output'],
    ['a fragment that is not there', '<a href="#nothing">BLOG</a>', '#nothing is not in the page'],
    ['a refresh to another site', '<meta http-equiv="refresh" content="0; URL=\'https://izzy.example/\'">', 'https://izzy.example/ is not a link'],
    // review 2 of #185: any base, since a proven one would move every other address
    ['a base elsewhere', '<base href="https://izzy.example/">', '<base> moves every address of the page'],
    ['a base that is a proven link', '<base href="https://izzy.agency/en/contact/">', '<base> moves every address of the page'],
    ['a base on the same site', '<base href="/fr/">', '<base> moves every address of the page'],
    ['a base without an address', '<base target="_blank">', '<base> moves every address of the page'],
    ["an absolute address on the checker's own origin", '<a href="https://page.invalid/_astro/Logo.svg">BLOG</a>', 'https://page.invalid/_astro/Logo.svg is not a link'],
    ['the same without its scheme', '<a href="//page.invalid/_astro/Logo.svg">BLOG</a>', 'https://page.invalid/_astro/Logo.svg is not a link'],
    ['the same with backslashes, a tab and a space', '<a href=" \\&#9;/page.invalid/_astro/Logo.svg">BLOG</a>', 'https://page.invalid/_astro/Logo.svg is not a link'],
    ['the same with a scheme and no slashes', '<a href="https:/_astro/Logo.svg">BLOG</a>', 'https://page.invalid/_astro/Logo.svg is not a link'],
    ['a form', '<form action="https://izzy.example/"></form>', 'https://izzy.example/ is not a link'],
    ['a srcset', '<img alt="" srcset="https://izzy.example/a.png 2x">', 'https://izzy.example/a.png is not a link'],
    ['a srcset with a non-breaking space', '<img alt="" srcset="/_astro/Logo.svg&nbsp;2x">', '/_astro/Logo.svg%C2%A02x is not in the built output'],
    ['a srcset with an unknown descriptor', '<img alt="" srcset="/_astro/Logo.svg 2y">', '<img srcset> "/_astro/Logo.svg 2y" is not read'],
    ['a srcset with two descriptors', '<img alt="" srcset="/_astro/Logo.svg 2x 100w">', '<img srcset> "/_astro/Logo.svg 2x 100w" is not read'],
    ['a srcset with an empty candidate', '<img alt="" srcset="/_astro/Logo.svg 1x,, /_astro/Logo.svg 2x">', '<img srcset> "/_astro/Logo.svg 1x,, /_astro/Logo.svg 2x" is not read'],
    ['a srcset whose second address is not built', '<img alt="" srcset="/_astro/Logo.svg, /_astro/Other.svg 2x">', '/_astro/Other.svg is not in the built output'],
    ['an image set of a preload', '<link rel="preload" as="image" imagesrcset="/_astro/Other.svg 100w">', '/_astro/Other.svg is not in the built output'],
    ['a poster', '<video poster="https://izzy.example/a.png"></video>', 'https://izzy.example/a.png is not a link'],
    ['a ping', '<a href="#x" id="x" ping="https://izzy.example/">BLOG</a>', 'https://izzy.example/ is not a link'],
    ['a citation', '<blockquote cite="https://izzy.example/">BLOG</blockquote>', 'https://izzy.example/ is not a link'],
  ])('refuses %s', (_what, body, found) => {
    expect(check(body)).toEqual([expect.stringContaining(found)]);
  });

  it('gives back the outward links it found', () => {
    const html = page('<a href="https://izzy.agency/en/contact/">BLOG</a><a href="/fr/services/">BLOG</a>');
    expect(pageProblems(html, '/en/services/index.html', proven, FILES).links).toEqual(['https://izzy.agency/en/contact/']);
  });
});

describe('texts of the stylesheets', () => {
  it.each(['a::after{content:""}', 'a::after{content:"→"}', 'a::after{content:none}', 'a::after{content:"\\2192"}', 'a::after{content:"→" / ""}', 'a{justify-content:center}', '.sm\\:flex{color:red}', 'ul{list-style:none}'])('accepts %s', (css) => {
    expect(cssProblems(css)).toEqual([]);
  });

  it.each([
    ['a::after{content:"Everything"}', '"Everything"'],
    ['a::after{content:"\\45 verything"}', '"Everything"'],
    ['a::after{content:"→" / "Everything"}', '"Everything"'],
    ['@media print{a::after{CONTENT:"1"}}', '"1"'],
    ['a::after{content:var(--label)}', 'var('],
    ['a::after{content:attr(data-label)}', 'attr('],
    // review 2 of #185: a letter or a digit is refused in any string, proven or not
    ['a::after{content:"BLOG"}', '"BLOG"'],
    ['a::after{content:"→" "BLOG"}', '"BLOG"'],
    ['a::after{content:counter(item)}', 'counter('],
    ['a::after{content:counters(item, "→")}', 'counters('],
    ['p::after { \\63 ontent: "Everything" }', '\\63'],
    ['p::after{c\\6fntent:"→"}', 'c\\6fntent'],
    // the other properties that show a string
    ['q{quotes:"Everything" "→"}', '"Everything"'],
    ['ul{list-style-type:"Everything"}', '"Everything"'],
    ['ul{LIST-STYLE:inside "Everything"}', '"Everything"'],
  ])('refuses %s', (css, found) => {
    expect(cssProblems(css)).toEqual([expect.stringContaining(found)]);
  });

  it('are read in a page too, in its <style>', () => {
    expect(check('<style>a::after{content:"Everything"}</style>')).toEqual([expect.stringContaining('"Everything"')]);
    expect(check('<style>a::after{content:"PAGE INTROUVABLE"}</style>')).toEqual([expect.stringContaining('"PAGE INTROUVABLE"')]);
  });
});
