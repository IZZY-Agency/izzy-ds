#!/usr/bin/env node
// Writes the example app's string resources and its service catalog from izzy.agency's own files, at the commit
// content-source.json pins (Plan 6 Task 18). Only real site copy: the keys, labels and services content-source.json
// names, the app's name from the site's logo alt text, and each service's page address from the site's own service
// pages; no case study, testimonial or ticker (they name clients). content-source.json `patterns` are the one
// exception, and say so: composition patterns (positional placeholders and punctuation only, which the strings test
// enforces) that let a locale order the site's own texts.
// Run: node examples/izzy/android/tools/extract-strings.mjs --source <izzy.agency checkout> [--out <dir>]
// It reads each file from the pinned commit, whatever the checkout's HEAD and working tree hold, and refuses a repository
// without that commit. --out (default: this android folder) is where app/src/main/... is written.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ANDROID = path.join(import.meta.dirname, '..');
const LOCALES = ['en', 'fr'];
const PACKAGE = 'agency.izzy.ds.example';

/**
 * A string as the text of an Android `<string>` resource: `\` `'` `"` escaped with a backslash, a leading `@` or `?`
 * escaped (it would read as a reference), a newline as `\n`, and `&` `<` `>` as XML entities.
 * @param {string} s
 * @returns {string}
 */
export function androidStringXml(s) {
  let out = s
    .replaceAll('\\', '\\\\')
    .replaceAll("'", "\\'")
    .replaceAll('"', '\\"')
    .replaceAll('\n', '\\n')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
  if (out.startsWith('@') || out.startsWith('?')) out = `\\${out}`;
  return out;
}

class Refusal extends Error {}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if ((flag !== '--source' && flag !== '--out') || value === undefined) throw new Refusal(`unknown or incomplete argument ${flag}`);
    out[flag.slice(2)] = value;
  }
  if (out.source === undefined) throw new Refusal('--source <izzy.agency checkout> is required');
  return out;
}

function resources(header, entries) {
  const lines = entries.map(({ name, value, fixed }) => `    <string name="${name}"${fixed ? ' translatable="false"' : ''}>${androidStringXml(value)}</string>`);
  return `<?xml version="1.0" encoding="utf-8"?>\n<!-- ${header} -->\n<resources>\n${lines.join('\n')}\n</resources>\n`;
}

/** The text of the `<a>` whose aria-label is `t('<key>', …)` in LangSwitcher.astro. */
function label(astro, key) {
  const m = new RegExp(`aria-label=\\{t\\('${key.replaceAll('.', '\\.')}'[^>]*>([^<]+)</a>`).exec(astro);
  if (m === null) throw new Refusal(`LangSwitcher.astro has no link labelled by ${key}`);
  return m[1].trim();
}

/**
 * The address of a service's page, from the site's own service page for the locale: the one template literal there
 * that ends in `${service.slug}/` (the breadcrumb's `item`), with the slug put in.
 */
function servicePage(page, rel, slug) {
  const prefixes = [...page.matchAll(/`(https:\/\/[^`$]+\/)\$\{service\.slug\}\/`/g)].map((m) => m[1]);
  if (prefixes.length !== 1) throw new Refusal(`${rel} must have exactly one https:// template ending in \${service.slug}/ (found ${prefixes.length})`);
  const url = `${prefixes[0]}${slug}/`;
  // written into Kotlin as a plain string literal: nothing that would need escaping or start a template
  if (!/^https:\/\/[A-Za-z0-9./_-]+\/$/.test(url)) throw new Refusal(`${rel}: ${url} is not a plain https address`);
  return url;
}

/** The site's own name: the alt text of the one `<img>` in Nav.astro, the logo. */
function siteName(nav) {
  const alts = [...nav.matchAll(/<img\b[^>]*\balt="([^"]+)"/g)].map((m) => m[1].trim());
  if (alts.length !== 1 || alts[0] === '') throw new Refusal(`Nav.astro must have exactly one <img> with an alt text (found ${alts.length})`);
  return alts[0];
}

const contentSource = () => JSON.parse(readFileSync(path.join(ANDROID, 'content-source.json'), 'utf8'));

/**
 * Reads files of a repository at a commit, whatever its HEAD, its working tree and its replace refs hold. The tests of the
 * example read the site through it too (siteAt in test/support/site-copy.ts).
 * @param {string} repo
 * @param {string} commit
 * @param {string} needs what to give instead, when the repository has no such commit
 * @returns {(file: string) => string}
 */
export function filesAt(repo, commit, needs) {
  const git = (...args) => execFileSync('git', ['--no-replace-objects', '-C', repo, ...args], { stdio: 'pipe' });
  try {
    git('cat-file', '-e', `${commit}^{commit}`);
  } catch (cause) {
    throw new Refusal(`${repo} has no commit ${commit}: ${needs}`, { cause });
  }
  return (file) => {
    const bytes = git('show', `${commit}:${file}`);
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch (cause) {
      throw new Refusal(`${file} is not UTF-8 at ${commit}`, { cause });
    }
  };
}

/** Writes the files below outDir and returns their paths; `site` gives the text of a file of the site at the pinned commit. */
export function extract(site, outDir) {
  const spec = contentSource();
  const keys = Object.values(spec.strings);
  if (JSON.stringify(keys) !== JSON.stringify(spec.keys)) throw new Refusal('content-source.json: keys must list the keys of strings, in order');

  const file = (rel) => {
    if (!spec.files.includes(rel)) throw new Refusal(`${rel} is not in content-source.json files`);
    return site(rel);
  };
  const short = spec.commit.slice(0, 7);
  const header = (rel) => `Generated by tools/extract-strings.mjs from ${spec.site} ${rel} at ${short}. Do not edit.`;
  const write = (rel, text) => {
    const to = path.join(outDir, rel);
    mkdirSync(path.dirname(to), { recursive: true });
    writeFileSync(to, text);
  };
  const plans = [];

  const astro = file('src/components/LangSwitcher.astro');
  if (spec.appName?.from !== 'img alt') throw new Refusal('content-source.json: appName.from must be "img alt"');
  const appName = { name: spec.appName.name, value: siteName(file(spec.appName.file)), fixed: true };
  const enServices = JSON.parse(file('src/content/services/en.json'));
  if (spec.servicePages?.from !== 'template ${service.slug}') throw new Refusal('content-source.json: servicePages.from must be "template ${service.slug}"');
  /** num → locale → the service's page on the site */
  const pages = new Map(spec.services.map(({ num }) => [num, {}]));
  for (const locale of LOCALES) {
    const i18n = JSON.parse(file(`src/i18n/${locale}.json`));
    const entries = Object.entries(spec.strings).map(([name, key]) => {
      const value = i18n[key];
      if (typeof value !== 'string' || value === '') throw new Refusal(`src/i18n/${locale}.json has no ${key}`);
      return { name, value };
    });
    for (const [name, { locales }] of Object.entries(spec.patterns)) {
      if (typeof locales[locale] !== 'string') throw new Refusal(`content-source.json: patterns.${name} has no ${locale}`);
      entries.push({ name, value: locales[locale] });
    }
    if (locale === 'en') {
      entries.unshift(appName);
      for (const [name, key] of Object.entries(spec.labels)) entries.push({ name, value: label(astro, key), fixed: true });
    }
    const dir = locale === 'en' ? 'values' : `values-${locale}`;
    plans.push([`app/src/main/res/${dir}/strings.xml`, resources(`${header(locale === 'en' ? `src/i18n/en.json, ${spec.appName.file}, src/components/LangSwitcher.astro` : `src/i18n/${locale}.json`)} ${Object.keys(spec.patterns).join(', ')}: content-source.json patterns, not from the site.`, entries)]);

    // Services: joined to EN by num (FR slugs differ); names from the EN slug.
    const services = JSON.parse(file(`src/content/services/${locale}.json`));
    const pageRel = spec.servicePages.file.replace('{locale}', locale);
    const page = file(pageRel);
    const rows = spec.services.flatMap(({ num, slug }) => {
      const en = enServices.find((s) => s.num === num);
      if (en?.slug !== slug) throw new Refusal(`src/content/services/en.json: ${num} is not ${slug}`);
      const s = services.find((x) => x.num === num);
      if (s === undefined || !s.title || !s.subtitle) throw new Refusal(`src/content/services/${locale}.json has no title and subtitle for ${num}`);
      if (typeof s.slug !== 'string' || s.slug === '') throw new Refusal(`src/content/services/${locale}.json has no slug for ${num}`);
      pages.get(num)[locale] = servicePage(page, pageRel, s.slug);
      const id = slug.replaceAll('-', '_');
      return [
        ...(locale === 'en' ? [{ name: `service_${id}_num`, value: num, fixed: true }] : []),
        { name: `service_${id}_title`, value: s.title },
        { name: `service_${id}_subtitle`, value: s.subtitle },
      ];
    });
    plans.push([`app/src/main/res/${dir}/strings_services.xml`, resources(header(`src/content/services/${locale}.json`), rows)]);
  }

  const order = enServices.map((s) => s.num);
  const nums = spec.services.map((s) => s.num);
  if (JSON.stringify(nums) !== JSON.stringify(order.filter((n) => nums.includes(n)))) throw new Refusal('content-source.json services are not in site order');
  const catalog = [
    `// ${header(`src/content/services/{en,fr}.json, ${spec.servicePages.file}`)}`,
    `package ${PACKAGE}.ui.services`,
    '',
    'import agency.izzy.ds.example.R',
    'import androidx.annotation.StringRes',
    '',
    "/** One service of the curated list: its number, title and subtitle resources, and its page on the site in EN and FR. */",
    'data class ServiceEntry(',
    '    @StringRes val num: Int,',
    '    @StringRes val title: Int,',
    '    @StringRes val subtitle: Int,',
    '    val pageEn: String,',
    '    val pageFr: String,',
    ')',
    '',
    "/** The service's page in the app's language: French for French, English otherwise (the pseudo-locales included). */",
    'fun ServiceEntry.page(language: String): String = if (language == "fr") pageFr else pageEn',
    '',
    "/** The curated 12 services, in the site's order. */",
    'val serviceCatalog: List<ServiceEntry> = listOf(',
    ...spec.services.flatMap(({ num, slug }) => {
      const id = slug.replaceAll('-', '_');
      const { en, fr } = pages.get(num);
      return [
        '    ServiceEntry(',
        `        num = R.string.service_${id}_num,`,
        `        title = R.string.service_${id}_title,`,
        `        subtitle = R.string.service_${id}_subtitle,`,
        `        pageEn = ${JSON.stringify(en)},`,
        `        pageFr = ${JSON.stringify(fr)},`,
        '    ),',
      ];
    }),
    ')',
    '',
  ].join('\n');
  plans.push([`app/src/main/kotlin/${PACKAGE.replaceAll('.', '/')}/ui/services/ServiceCatalog.kt`, catalog]);

  for (const [rel, text] of plans) write(rel, text);
  return plans.map(([rel]) => rel);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { source, out = ANDROID } = args(process.argv.slice(2));
    const site = filesAt(path.resolve(source), contentSource().commit, '--source must be a checkout of the izzy.agency site that has it');
    for (const rel of extract(site, path.resolve(out))) process.stdout.write(`extract-strings: wrote ${rel}\n`);
  } catch (e) {
    process.stderr.write(`extract-strings: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  }
}
