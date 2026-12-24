// The IZZY example's Android strings and fonts (Plan 6 Task 18). The strings come from izzy.agency at one commit,
// through examples/izzy/android/tools/extract-strings.mjs; the fonts are Plan 4's, copied by copy-fonts.mjs.
// The check against the site runs only with IZZY_SITE set to an izzy.agency checkout (any HEAD: the site's files are read
// at the commit, by site-copy.ts); without it that test is skipped and says why. That each text is the site's is also
// proven without the checkout, by copy-proof.test.ts; this test proves that the files are what the generator writes.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { androidStringXml, extract } from '../../examples/izzy/android/tools/extract-strings.mjs';
import { sha256 } from '../../src/core/safe-fs.js';
import { packageRoot } from '../../src/core/package-root.js';
import { tempDir } from '../helpers/temp.js';
import { siteAt } from '../support/site-copy.js';

const EXAMPLE = path.join(import.meta.dirname, '../../examples/izzy');
const ANDROID = path.join(EXAMPLE, 'android');
const RES = path.join(ANDROID, 'app/src/main/res');
const COMMIT = 'b078e5c0d93ff3f1ab3dd4ccf4278a8d1e6ed1c7';
const SITE = process.env.IZZY_SITE;

const read = (file: string): string => readFileSync(file, 'utf8');
const json = <T>(file: string): T => JSON.parse(read(file)) as T;
const names = (xml: string): string[] => [...xml.matchAll(/<string name="([^"]+)"/g)].map((m) => m[1]!);

interface ContentSource {
  commit: string;
  files: string[];
  keys: string[];
  services: { num: string; slug: string }[];
  appName: { name: string; file: string; from: string };
}
const source = (): ContentSource => json<ContentSource>(path.join(ANDROID, 'content-source.json'));

/** Every file extract-strings.mjs writes, relative to the android folder. */
const GENERATED = [
  'app/src/main/res/values/strings.xml',
  'app/src/main/res/values-fr/strings.xml',
  'app/src/main/res/values/strings_services.xml',
  'app/src/main/res/values-fr/strings_services.xml',
  'app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServiceCatalog.kt',
];

describe('androidStringXml', () => {
  it.each([
    // test input
    ["Tout ce qu'il vous faut", "Tout ce qu\\'il vous faut"],
    ['"q"', '\\"q\\"'],
    ['@home', '\\@home'],
    ['?x', '\\?x'],
    ['a & b <c>', 'a &amp; b &lt;c&gt;'],
    ['l1\nl2', 'l1\\nl2'],
    ['a\\b', 'a\\\\b'],
    ['mid @ and ? stay', 'mid @ and ? stay'],
  ])('%j → %j', (input, output) => {
    expect(androidStringXml(input)).toBe(output);
  });
});

describe('examples/izzy/android strings', () => {
  it('content-source.json pins izzy.agency at b078e5c', () => {
    expect(source().commit).toBe(COMMIT);
  });

  it('content-source.json uses no case study, testimonial or ticker key (they name clients)', () => {
    const keys = source().keys;
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) expect(k).not.toMatch(/^(caseStudies|testimonials|ticker)\./);
  });

  it('lists the curated 12 services, in site order', () => {
    expect(source().services).toStrictEqual([
      { num: '001', slug: 'ai-training' },
      { num: '002', slug: 'agent-readiness-audit' },
      { num: '003', slug: 'ai-security' },
      { num: '004', slug: 'automatisation-ia-n8n' },
      { num: '005', slug: 'ai-visibility-audit' },
      { num: '006', slug: 'ai-integration' },
      { num: '007', slug: 'product-engineering' },
      { num: '008', slug: 'rescue-scale' },
      { num: '009', slug: 'product-design' },
      { num: '012', slug: 'fractional-cto' },
      { num: '014', slug: 'branding' },
      { num: '016', slug: 'long-term-support' },
    ]);
  });

  it("EN strings_services.xml has each service's number, untranslated; FR translates the 24 titles and subtitles", () => {
    const enXml = read(path.join(RES, 'values/strings_services.xml'));
    const en = names(enXml);
    const fixed = [...enXml.matchAll(/<string name="([^"]+)" translatable="false">/g)].map((m) => m[1]);
    const ids = source().services.map((s) => s.slug.replaceAll('-', '_'));
    expect(fixed).toStrictEqual(ids.map((id) => `service_${id}_num`));
    expect(en).toHaveLength(36);
    const fr = names(read(path.join(RES, 'values-fr/strings_services.xml')));
    expect(fr).toHaveLength(24);
    expect(fr).toStrictEqual(en.filter((n) => !fixed.includes(n)));
    for (const { num, slug } of source().services) {
      expect(enXml).toContain(`<string name="service_${slug.replaceAll('-', '_')}_num" translatable="false">${num}</string>`);
    }
  });

  it("strings.xml has the components' own site texts: the card's link and the button's sending label", () => {
    const strings = json<{ strings: Record<string, string> }>(path.join(ANDROID, 'content-source.json')).strings;
    expect(strings).toMatchObject({ card_view_details: 'accordion.viewDetails', button_sending: 'contactPage.formSending' });
    for (const dir of ['values', 'values-fr']) {
      const xml = names(read(path.join(RES, dir, 'strings.xml')));
      for (const name of ['card_view_details', 'button_sending']) expect(xml, `${dir} ${name}`).toContain(name);
    }
  });

  it('the composition patterns are not from the site and hold nothing but positional placeholders, punctuation and spaces', () => {
    const src = json<{ patterns: Record<string, { note: string; locales: Record<string, string> }> }>(path.join(ANDROID, 'content-source.json'));
    expect(Object.keys(src.patterns)).toStrictEqual(['card_link_name']);
    const card = src.patterns.card_link_name!;
    expect(card.note).toMatch(/not from the site/);
    expect(Object.keys(card.locales)).toStrictEqual(['en', 'fr']);
    for (const dir of ['values', 'values-fr']) {
      const xml = read(path.join(RES, dir, 'strings.xml'));
      const m = /<string name="card_link_name">([^<]*)<\/string>/.exec(xml);
      expect(m, dir).not.toBeNull();
      const value = m![1]!;
      // only %1$s and %2$s, each once, and between them nothing but punctuation and spaces: no word can enter
      expect(value.match(/%1\$s/g), dir).toHaveLength(1);
      expect(value.match(/%2\$s/g), dir).toHaveLength(1);
      expect(value.replaceAll('%1$s', '').replaceAll('%2$s', ''), dir).toMatch(/^[\s\p{P}]*$/u);
      expect(value, dir).toBe(card.locales[dir === 'values' ? 'en' : 'fr']);
    }
  });

  it("the app's label is the site's own name, from its logo's alt text in Nav.astro", () => {
    expect(source().files).toContain('src/components/Nav.astro');
    expect(source().appName).toStrictEqual({ name: 'app_name', file: 'src/components/Nav.astro', from: 'img alt' });
    expect(read(path.join(ANDROID, 'app/src/main/AndroidManifest.xml'))).toMatch(/<application\b[^>]*\sandroid:label="@string\/app_name"/);
  });

  it("ServiceCatalog.kt lists the 12 services in site order, each with its page on the site in EN and FR", () => {
    const kt = read(path.join(ANDROID, 'app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServiceCatalog.kt'));
    expect(kt).toContain('data class ServiceEntry(');
    const listed = [
      ...kt.matchAll(
        /ServiceEntry\(\s*num = R\.string\.service_(\w+)_num,\s*title = R\.string\.service_\1_title,\s*subtitle = R\.string\.service_\1_subtitle,\s*pageEn = "([^"]+)",\s*pageFr = "([^"]+)",\s*\)/g,
      ),
    ].map((m) => ({ id: m[1], en: m[2], fr: m[3] }));
    expect(listed.map((e) => e.id)).toStrictEqual(source().services.map((s) => s.slug.replaceAll('-', '_')));
    for (const [i, { slug }] of source().services.entries()) {
      expect(listed[i]!.en).toBe(`https://izzy.agency/en/services/${slug}/`);
      expect(listed[i]!.fr).toMatch(/^https:\/\/izzy\.agency\/fr\/services\/[a-z0-9-]+\/$/);
    }
    // the FR slug is the site's own, not the EN one (site src/content/services/fr.json at the commit)
    expect(listed[0]!.fr).toBe('https://izzy.agency/fr/services/formation-ia/');
    // French for French, English otherwise (the pseudo-locales included), as the web example's serviceHref
    expect(kt).toContain('fun ServiceEntry.page(language: String): String = if (language == "fr") pageFr else pageEn');
  });

  it("the service pages' address is read from the site's own service pages, listed in content-source.json files", () => {
    const src = json<{ files: string[]; servicePages: unknown }>(path.join(ANDROID, 'content-source.json'));
    expect(src.files).toEqual(expect.arrayContaining(['src/pages/en/services/[slug].astro', 'src/pages/fr/services/[slug].astro']));
    expect(src.servicePages).toStrictEqual({ file: 'src/pages/{locale}/services/[slug].astro', from: 'template ${service.slug}' });
  });

  it("each res/font file is the byte-exact copy of Plan 4's locked font", () => {
    const lock = json<{ files: { path: string; sha256: string }[] }>(path.join(EXAMPLE, 'fonts/fonts.lock.json'));
    const from: Record<string, string> = { 'space_grotesk.ttf': 'SpaceGrotesk-Variable.ttf', 'jetbrains_mono.ttf': 'JetBrainsMono-Variable.ttf' };
    expect(readdirSync(path.join(RES, 'font')).sort()).toStrictEqual(Object.keys(from).sort());
    for (const [copy, original] of Object.entries(from)) {
      const entry = lock.files.find((f) => f.path === original);
      expect(entry, original).toBeDefined();
      expect(sha256(readFileSync(path.join(RES, 'font', copy))), copy).toBe(entry!.sha256);
    }
  });

  it.skipIf(SITE === undefined)(
    SITE === undefined
      ? 'regenerates byte-identical from izzy.agency at the commit (skipped: IZZY_SITE is not set to an izzy.agency checkout)'
      : 'regenerates byte-identical from izzy.agency at the commit',
    () => {
      const out = tempDir('izzy-android-strings-');
      expect(extract(siteAt(SITE!), out).sort()).toEqual([...GENERATED].sort());
      for (const rel of GENERATED) expect(read(path.join(out, rel)), rel).toBe(read(path.join(ANDROID, rel)));
    },
  );

  const command = (from: string, out: string) =>
    spawnSync(process.execPath, [path.join(ANDROID, 'tools/extract-strings.mjs'), '--source', from, '--out', out], { encoding: 'utf8' });

  // review 1, 11 and 12: whatever the checkout's HEAD and its working tree hold, the command reads the commit
  it.runIf(SITE !== undefined)('the generator as a command writes the five files into --out, and nothing else', () => {
    const out = tempDir('izzy-android-strings-');
    const run = command(SITE!, out);
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout.trim().split('\n').sort()).toEqual(GENERATED.map((rel) => `extract-strings: wrote ${rel}`).sort());
    const written = readdirSync(out, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(out, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
    expect(written.sort()).toEqual([...GENERATED].sort());
    for (const rel of GENERATED) expect(read(path.join(out, rel)), rel).toBe(read(path.join(ANDROID, rel)));
  });

  it('the generator as a command refuses a repository without the commit, and writes nothing', () => {
    const out = tempDir('izzy-android-strings-');
    // this repository: a real one, which never has the site's commit
    const run = command(packageRoot(), out);
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(new RegExp(`^extract-strings: .* has no commit ${COMMIT}: --source must be a checkout of the izzy\\.agency site that has it\\n$`));
    expect(readdirSync(out)).toEqual([]);
  });
});
