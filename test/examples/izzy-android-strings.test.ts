// The IZZY example's Android strings and fonts (Plan 6 Task 18). The strings come from izzy.agency at one commit,
// through examples/izzy/android/tools/extract-strings.mjs; the fonts are Plan 4's, copied by copy-fonts.mjs.
// The check against the site runs only with IZZY_SITE set to an izzy.agency clone (any HEAD: the test clones it
// again at the commit into a temp folder and never changes it); without it that test is skipped and says why.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { androidStringXml } from '../../examples/izzy/android/tools/extract-strings.mjs';
import { sha256 } from '../../src/core/safe-fs.js';
import { tempDir } from '../helpers/temp.js';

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

  it('EN and FR strings_services.xml declare the same 24 names', () => {
    const en = names(read(path.join(RES, 'values/strings_services.xml')));
    const fr = names(read(path.join(RES, 'values-fr/strings_services.xml')));
    expect(en).toHaveLength(24);
    expect(fr).toStrictEqual(en);
  });

  it('FR strings.xml translates every translatable EN name; the app name and the language labels are not translated', () => {
    const enXml = read(path.join(RES, 'values/strings.xml'));
    const fixed = [...enXml.matchAll(/<string name="([^"]+)" translatable="false">/g)].map((m) => m[1]);
    expect(fixed).toStrictEqual(['app_name', 'lang_option_en', 'lang_option_fr']);
    const fr = names(read(path.join(RES, 'values-fr/strings.xml')));
    expect(fr).toStrictEqual(names(enXml).filter((n) => !fixed.includes(n)));
  });

  it("the app's label is the site's own name, from its logo's alt text in Nav.astro", () => {
    expect(source().files).toContain('src/components/Nav.astro');
    expect(source().appName).toStrictEqual({ name: 'app_name', file: 'src/components/Nav.astro', from: 'img alt' });
    expect(read(path.join(ANDROID, 'app/src/main/AndroidManifest.xml'))).toMatch(/<application\b[^>]*\sandroid:label="@string\/app_name"/);
  });

  it('ServiceCatalog.kt lists the 12 services in site order', () => {
    const kt = read(path.join(ANDROID, 'app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServiceCatalog.kt'));
    expect(kt).toContain('data class ServiceEntry(@StringRes val title: Int, @StringRes val subtitle: Int)');
    const listed = [...kt.matchAll(/ServiceEntry\(R\.string\.service_(\w+)_title, R\.string\.service_\1_subtitle\)/g)].map((m) => m[1]);
    expect(listed).toStrictEqual(source().services.map((s) => s.slug.replaceAll('-', '_')));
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
      ? 'regenerates byte-identical from izzy.agency at the commit (skipped: IZZY_SITE is not set to an izzy.agency clone)'
      : 'regenerates byte-identical from izzy.agency at the commit',
    () => {
      const site = path.join(tempDir('izzy-android-site-'), 'site');
      execFileSync('git', ['clone', '--quiet', '--local', '--no-checkout', SITE!, site]);
      execFileSync('git', ['-C', site, 'checkout', '--quiet', COMMIT]);
      const out = tempDir('izzy-android-strings-');
      execFileSync(process.execPath, [path.join(ANDROID, 'tools/extract-strings.mjs'), '--source', site, '--out', out]);
      for (const rel of GENERATED) expect(read(path.join(out, rel)), rel).toBe(read(path.join(ANDROID, rel)));
    },
    120_000,
  );
});
