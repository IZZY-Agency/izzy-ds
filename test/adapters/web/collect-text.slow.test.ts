// The texts the check for hard-coded strings reads of a page (collectTexts), in Playwright's Chromium. Every page here is
// a test input.
import { chromium, type Browser } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { collectTexts } from '../../../src/adapters/web/rendered/collect-text.js';
import { STORYBOOK_CHROME } from '../../../src/adapters/web/rendered/plan-file.js';

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const STEPS = 10_000; // far more than any walk over the pages here takes

/** What collectTexts gives for `html`. A walk that doesn't end throws in the page after STEPS steps, so it fails at once and never hangs. */
async function textsOf(html: string, chrome: string | null = null) {
  const page = await browser.newPage();
  try {
    await page.setContent(html);
    await page.evaluate((most) => {
      const own = Object.getOwnPropertyDescriptor(Element.prototype, 'previousElementSibling')!; // every step up reads it
      let steps = 0;
      Object.defineProperty(Element.prototype, 'previousElementSibling', { ...own, get(this: Element) {
        if (++steps > most) throw new Error('the walk up from an element does not end');
        return own.get!.call(this) as Element | null;
      } });
    }, STEPS);
    return await page.evaluate(collectTexts, chrome);
  } finally {
    await page.close();
  }
}

describe("a form's field with the name of a property (issue #339)", () => {
  const withField = (name: string) =>
    `<!doctype html><title>Test title</title><meta name="description" content="Test description"><h1>Before</h1>` +
    `<form title="Form title"><p>Text to translate</p><input name="${name}" placeholder="Hint"><button value="Go">Send</button></form><p>After</p>`;
  const FORM = 'body > form:nth-of-type(1)';
  const texts = [
    { kind: 'text', text: 'Before', where: 'body > h1:nth-of-type(1)' },
    { kind: 'text', text: 'Text to translate', where: `${FORM} > p:nth-of-type(1)` },
    { kind: 'text', text: 'Send', where: `${FORM} > button:nth-of-type(1)` },
    { kind: 'text', text: 'After', where: 'body > p:nth-of-type(1)' },
    { kind: 'attr', text: 'Form title', where: `attr:title@${FORM}` },
    { kind: 'attr', text: 'Hint', where: `attr:placeholder@${FORM} > input:nth-of-type(1)` },
    { kind: 'attr', text: 'Go', where: `attr:value@${FORM} > button:nth-of-type(1)` },
  ];
  const ofDocument = [{ kind: 'attr', text: 'Test title', where: 'title' }, { kind: 'attr', text: 'Test description', where: 'meta-description' }];

  // `email` is the twin. The first seven after it changed what was read; the rest are names a form's fields have in practice.
  it.each([
    'email', 'childNodes', 'parentElement', 'previousElementSibling', 'localName', 'nodeType', 'getAttribute', 'matches',
    'id', 'title', 'name', 'lang', 'dir', 'hidden', 'children', 'action', 'method', 'target',
  ])('named %s changes neither the texts nor their places', async (name) => {
    expect(await textsOf(withField(name))).toEqual([...texts, ...ofDocument]);
    // in a Storybook gallery each element is held against the gallery's own markup too, and the document's title is not the story's
    expect(await textsOf(withField(name), STORYBOOK_CHROME)).toEqual([...texts, ofDocument[1]]);
  });

  // Every name there is, so that a read added later is held too.
  it('named as any property a form has changes nothing', async () => {
    const page = await browser.newPage();
    const names = await page.evaluate(() => {
      const all = new Set<string>();
      for (let o: object | null = HTMLFormElement.prototype; o !== null; o = Object.getPrototypeOf(o) as object | null) for (const k of Object.getOwnPropertyNames(o)) all.add(k);
      return [...all];
    }).finally(() => page.close());
    expect(names).toEqual(expect.arrayContaining(['childNodes', 'getAttribute', 'elements', 'valueOf']));
    // some at a time, each in a form of its own, whose place tells which name it was
    for (let from = 0; from < names.length; from += 25) {
      const some = names.slice(from, from + 25);
      const read = await textsOf(`<!doctype html>${some.map((name) => `<form title="T"><p>Text</p><input name="${name}"></form>`).join('')}`, STORYBOOK_CHROME);
      expect(read, some.join(' ')).toEqual([
        ...some.map((_, i) => ({ kind: 'text', text: 'Text', where: `body > form:nth-of-type(${i + 1}) > p:nth-of-type(1)` })),
        ...some.map((_, i) => ({ kind: 'attr', text: 'T', where: `attr:title@body > form:nth-of-type(${i + 1})` })),
      ]);
    }
  });

  it('still skips a form that is marked as runtime data, and what the gallery adds', async () => {
    const page = '<form translate="no"><p>Data</p><input name="getAttribute"></form><form class="sb-wrapper"><p>Panel</p><input name="matches"></form><p>Text</p>';
    expect(await textsOf(page, STORYBOOK_CHROME)).toEqual([{ kind: 'text', text: 'Text', where: 'body > p:nth-of-type(1)' }]);
  });
});

it("a title marked as runtime data isn't read, with or without a form's field of that name", async () => {
  const page = '<!doctype html><title translate=" NO">Card · default</title><p>Text</p>';
  const text = [{ kind: 'text', text: 'Text', where: 'body > p:nth-of-type(1)' }];
  expect(await textsOf(page)).toEqual(text);
  expect(await textsOf(`${page}<form name="title"><input name="getAttribute"></form>`)).toEqual(text);
});

// What no field's name can take, a script can define: on a text, a button, the title and the document too.
it('a property that a script defines on a node stands in for nothing that is read', async () => {
  const html = '<!doctype html><title>Test title</title><meta name="description" content="Test description"><p>One <b>two</b></p><p>Three</p><button value="Go">Send</button><style>p{}</style>';
  const plain = await textsOf(html);
  expect(plain.map((t) => t.text)).toEqual(['One', 'two', 'Three', 'Send', 'Go', 'Test title', 'Test description']);
  const define = `<script>
    const all = document.createNodeIterator(document), nodes = [];
    for (let n = all.nextNode(); n !== null; n = all.nextNode()) nodes.push(n);
    for (const n of nodes) for (const name of ['childNodes', 'parentElement', 'previousElementSibling', 'localName', 'nodeType', 'textContent', 'getAttribute', 'matches', 'body', 'title', 'querySelector'])
      Object.defineProperty(n, name, { value: 'x' });
  </script>`;
  expect(await textsOf(html + define)).toEqual(plain);
  expect(await textsOf(html + define, STORYBOOK_CHROME)).toEqual(plain.filter((t) => t.where !== 'title'));
});

it('a page with no form: every kind of text, in its order, at its place', async () => {
  const page = '<!doctype html><title> Test  title </title><meta name="Description" content=" Test description ">' +
    '<main aria-label="Main"><p>One <b>two</b>\n three</p><p>Four</p><script>var five</script><style>p{}</style><template><p>Six</p></template><noscript>Seven</noscript>' +
    '<p translate="no">Eight</p><img alt="Nine" title="Ten" src="data:,"><button value="Eleven" aria-description="Twelve"> </button></main>' +
    '<input type="submit" value="Thirteen"><input value="Fourteen" placeholder="Fifteen"><svg><text>Sixteen</text></svg><div class="sb-wrapper">Seventeen</div>';
  const MAIN = 'body > main:nth-of-type(1)';
  const body = [
    { kind: 'text', text: 'One', where: `${MAIN} > p:nth-of-type(1)` },
    { kind: 'text', text: 'two', where: `${MAIN} > p:nth-of-type(1) > b:nth-of-type(1)` },
    { kind: 'text', text: 'three', where: `${MAIN} > p:nth-of-type(1)` },
    { kind: 'text', text: 'Four', where: `${MAIN} > p:nth-of-type(2)` },
    { kind: 'text', text: 'Sixteen', where: 'body > svg:nth-of-type(1) > text:nth-of-type(1)' },
  ];
  const panel = { kind: 'text', text: 'Seventeen', where: 'body > div:nth-of-type(1)' };
  const attrs = [
    { kind: 'attr', text: 'Main', where: `attr:aria-label@${MAIN}` },
    { kind: 'attr', text: 'Nine', where: `attr:alt@${MAIN} > img:nth-of-type(1)` },
    { kind: 'attr', text: 'Ten', where: `attr:title@${MAIN} > img:nth-of-type(1)` },
    { kind: 'attr', text: 'Twelve', where: `attr:aria-description@${MAIN} > button:nth-of-type(1)` },
    { kind: 'attr', text: 'Eleven', where: `attr:value@${MAIN} > button:nth-of-type(1)` },
    { kind: 'attr', text: 'Thirteen', where: 'attr:value@body > input:nth-of-type(1)' },
    { kind: 'attr', text: 'Fifteen', where: 'attr:placeholder@body > input:nth-of-type(2)' },
  ];
  const description = { kind: 'attr', text: 'Test description', where: 'meta-description' };
  expect(await textsOf(page)).toEqual([...body, panel, ...attrs, { kind: 'attr', text: 'Test title', where: 'title' }, description]);
  expect(await textsOf(page, STORYBOOK_CHROME)).toEqual([...body, ...attrs, description]);
});
