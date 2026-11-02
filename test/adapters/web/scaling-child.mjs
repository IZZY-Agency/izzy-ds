// The child of scaling.slow.test.ts (PR #16 round 7, row 0): runs one input family at each given size, with the
// sources loaded as they are (`.js` imports resolved to the `.ts` files beside them), and prints one JSON line:
// { family, runs: [{ bytes, ms, out }] }, `ms` the median of three measures of one run, after a warm-up run, and `out`
// what the run gives (its count of findings or sites, or `error: …` when a tool refuses the input, as a unit's error
// would). Every input is a test input built here. Usage: node --max-old-space-size=256 scaling-child.mjs <family>
// <bytes,bytes,...>
import { existsSync, readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.includes('/src/')) {
      const url = new URL(`${specifier.slice(0, -3)}.ts`, context.parentURL);
      if (existsSync(url)) return { url: url.href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  // the compiled check's own split of a build into each class's declarations, as the Tailwind check makes it
  load(url, context, next) {
    if (url.endsWith('/src/adapters/web/source/tailwind-compile.ts')) {
      return { format: 'module-typescript', source: `${readFileSync(fileURLToPath(url), 'utf8')}\nexport { split as scalingSplit, baselineOf as scalingBaseline };`, shortCircuit: true };
    }
    return next(url, context);
  },
});
const require = createRequire(path.join(repo, 'package.json'));
const src = (name) => import(pathToFileURL(path.join(repo, 'src', name)).href);

const t = await src('adapters/web/source/templates/index.ts');
const { markerSourcesOf } = await src('adapters/web/source/templates/markers.ts');
const { classifyProject } = await src('adapters/web/project.ts');
const { indexRegistry } = await src('core/registry.ts');
const { classMotion, NO_UTILITIES } = await src('adapters/web/source/tailwind-motion.ts');
const { applySitesOf, scalingSplit, scalingBaseline } = await src('adapters/web/source/tailwind-compile.ts');
const { motionOfRoot } = await src('adapters/web/source/stylelint-plugin.ts');
const project = { ...classifyProject({}, {}), root: repo, dir: repo };
const scope = { index: indexRegistry({ version: 1, prefix: 'izzy', tokens: [], generated: { web: [], ios: [], android: [] } }), feeds: new Map(), prefix: 'izzy' };
const MOTION = ['izzy-ds/transition-all', 'izzy-ds/animated-layout-property', 'izzy-ds/hover-scale'];
const plugin = path.join(repo, 'src/adapters/web/source/stylelint-plugin.ts');
const stylelint = (await import(pathToFileURL(require.resolve('stylelint')).href)).default;
const tailwind = require('tailwindcss');

const range = (k, f) => Array.from({ length: k }, (_, i) => f(i)).join('');

// Each family: a text of k repeats, and what is run on it.
// - tpl: the template unit's pass (the scan, then checkSites: the value checks and the motion rules);
// - classes: the template's class sites (the scan) through the motion rules (classMotion) on the Tailwind build of them;
// - css: a stylesheet's parse in its syntax and the plugin's reading of each of its roots (motionOfRoot, what its three
//   rules share). A Less one is parsed by postcss-less's own parser, without the walk its `parse` adds afterwards, which
//   looks each node's source up in the whole text (quadratic, and not this PR's code); stylelint is left out too, since
//   it stringifies a root recursively (a deep one throws) and isn't this PR's code;
// - stylelint: standalone stylelint with the plugin's three motion rules, parse included;
// - apply: a stylesheet's @apply classes (applySitesOf) through the motion rules on the Tailwind build of them.
// The framework parsers (oxc, Vue's, Svelte's, Astro's) run once, outside the timed run: they aren't this PR's code, and
// Svelte's checks an element's attributes against each other (quadratic in their count). HTML's parse is izzy-ds's own
// tag-path reading (htmlparser2's callbacks), so it is timed. Deep nesting stays inside each parser's own depth limit
// (Svelte's recursion, about 500 elements; Astro's, about 5,000, which izzy-ds caps at 2,000; stylelint's stringify of a
// Less root); the families past a limit show it ends in an error unit, never a crash.
const FAMILIES = {
  // HTML
  'html: deep nesting': ['tpl', 'A.html', (k) => `${'<i class="a" style="color: red">'.repeat(k)}${'</i>'.repeat(k)}`],
  'html: many attributes': ['tpl', 'A.html', (k) => `<p class="transition-all" style="transition: width 1s" ${range(k, (i) => `data-a${i}="x" `)}>x</p>`],
  'html: duplicate attributes': ['tpl', 'A.html', (k) => `<p ${'class="a" style="transition: width 1s" '.repeat(k)}>x</p>`],
  'html: long class list': ['classes', 'A.html', (k) => `<p class="transition-all duration-300 ${'p-px rounded '.repeat(k)}">x</p>`],
  'html: long attribute value': ['tpl', 'A.html', (k) => `<p style="transition: width 1s; font-family: ${'a, '.repeat(k)}b">x</p>`],
  'html: many declarations': ['tpl', 'A.html', (k) => `<p style="${'transition-duration: 1ms; '.repeat(k)}transition-property: width">x</p>`],
  'html: entity-heavy text': ['tpl', 'A.html', (k) => `<p class="${'a&amp;b '.repeat(k)}" style="font-family: ${'&quot;a&quot;, '.repeat(k)}b;\ntransition: width 1s">${'&amp; '.repeat(k)}</p>`],
  'html: long transition list': ['tpl', 'A.html', (k) => `<p style="transition: ${'width 0s, '.repeat(k)}width 1s">x</p>`],
  // JSX
  'jsx: deep nesting': ['tpl', 'A.tsx', (k) => `export const A = () => ${'<i className="a">'.repeat(k)}${'</i>'.repeat(k)};\n`],
  'jsx: many attributes': ['tpl', 'A.tsx', (k) => `export const A = () => <p className="transition-all" style={{ transition: 'width 1s' }} ${range(k, (i) => `data-a${i}="x" `)}/>;\n`],
  'jsx: duplicate attributes': ['tpl', 'A.tsx', (k) => `export const A = () => <p ${'className="a" style={{ transition: \'width 1s\' }} '.repeat(k)}/>;\n`],
  'jsx: long class list': ['classes', 'A.tsx', (k) => `export const A = () => <p className="transition-all duration-300 ${'p-px rounded '.repeat(k)}" />;\n`],
  'jsx: many holes': ['classes', 'A.tsx', (k) => `export const A = ({ a }) => <p className={\`transition-all ${'p-px ${a} '.repeat(k)}\`} />;\n`],
  'jsx: joined strings': ['classes', 'A.tsx', (k) => `export const A = () => <p className={${range(k, (i) => `'d-${i % 10}' + `)}'transition-all'} />;\n`],
  'jsx: style object': ['tpl', 'A.tsx', (k) => `export const A = () => <p style={{ ${'transitionDuration: \'1ms\', '.repeat(k)}transitionProperty: 'width' }} />;\n`],
  'jsx: many custom properties': ['tpl', 'A.tsx', (k) => `export const A = () => <p style={'transition: width 1s; ${'--x: 1px; '.repeat(k)}'} />;\n`],
  'jsx: long attribute value': ['tpl', 'A.tsx', (k) => `export const A = () => <p style={'transition: width 1s; font-family: ${'a, '.repeat(k)}b'} />;\n`],
  'jsx: entity-heavy text': ['tpl', 'A.tsx', (k) => `export const A = () => <p className="transition-all" style={{ transition: 'width 1s' }}>${'&amp; '.repeat(k)}</p>;\n`],
  // Vue
  'vue: deep nesting': ['tpl', 'A.vue', (k) => `<template>${'<i class="a" style="color: red">'.repeat(k)}${'</i>'.repeat(k)}</template>\n`],
  'vue: many attributes': ['tpl', 'A.vue', (k) => `<template><p class="transition-all" style="transition: width 1s" ${range(k, (i) => `data-a${i}="x" `)}></p></template>\n`],
  'vue: long class list': ['classes', 'A.vue', (k) => `<template><p class="transition-all duration-300 ${'p-px rounded '.repeat(k)}"></p></template>\n`],
  'vue: many holes': ['classes', 'A.vue', (k) => `<template><p :class="['transition-all', ${'a, '.repeat(k)}'p-px']"></p></template>\n`],
  'vue: many declarations': ['tpl', 'A.vue', (k) => `<template><p style="${'transition-duration: 1ms; '.repeat(k)}transition-property: width"></p></template>\n`],
  'vue: entity-heavy text': ['tpl', 'A.vue', (k) => `<template><p class="${'a&amp;b '.repeat(k)}" style="font-family: ${'&quot;a&quot;, '.repeat(k)}b;\ntransition: width 1s">${'&amp; '.repeat(k)}</p></template>\n`],
  // Svelte
  'svelte: deep nesting': ['tpl', 'A.svelte', (k) => `${`<i class="${'a '.repeat(200)}" style="color: red">`.repeat(k)}${'</i>'.repeat(k)}\n`],
  'svelte: deeper than its parser reads': ['tpl', 'A.svelte', (k) => `${'<i class="a">'.repeat(k)}${'</i>'.repeat(k)}\n`],
  'svelte: many attributes': ['tpl', 'A.svelte', (k) => `<p class="transition-all" style="transition: width 1s" ${range(k, (i) => `data-a${i}="x" `)}></p>\n`],
  'svelte: long class list': ['classes', 'A.svelte', (k) => `<p class="transition-all duration-300 ${'p-px rounded '.repeat(k)}"></p>\n`],
  'svelte: many holes in a class': ['classes', 'A.svelte', (k) => `<p class="transition-all ${'p-{a} q '.repeat(k)}"></p>\n`],
  'svelte: many holes in a style': ['tpl', 'A.svelte', (k) => `<p style="transition: width 1s; ${'color: {c}; '.repeat(k)}"></p>\n`],
  'svelte: long attribute value': ['tpl', 'A.svelte', (k) => `<p style="transition: width 1s; color: ${'a {c} '.repeat(k)}"></p>\n`],
  'svelte: entity-heavy text': ['tpl', 'A.svelte', (k) => `<p style="font-family: ${'&quot;a&quot;, '.repeat(k)}b;\ntransition: width 1s; color: {c}">${'&amp; '.repeat(k)}</p>\n`],
  // Astro: elements nest at most MAX_ASTRO_NESTING deep (its compiler aborts the process past about 5,000), so its deep
  // nesting is of heavier elements; one past the limit is refused, as the next family shows
  'astro: deep nesting': ['tpl', 'A.astro', (k) => `${range(k, () => '<div class="a b c d e f g h i j k l m n" style="color: red; padding: 0" data-x="yyyyyyyyyyyyyyyyyyyy">')}${'</div>'.repeat(k)}\n`],
  'astro: deeper than the compiler can parse': ['tpl', 'A.astro', (k) => `${'<i class="a b c d e f g">'.repeat(k)}${'</i>'.repeat(k)}\n`],
  'astro: many attributes': ['tpl', 'A.astro', (k) => `<p class="transition-all" style="transition: width 1s" ${range(k, (i) => `data-a${i}="x" `)}></p>\n`],
  'astro: duplicate attributes': ['tpl', 'A.astro', (k) => `<p ${'class="a" style="transition: width 1s" '.repeat(k)}></p>\n`],
  'astro: long class list': ['classes', 'A.astro', (k) => `<p class="transition-all duration-300 ${'p-px rounded '.repeat(k)}"></p>\n`],
  'astro: many holes': ['classes', 'A.astro', (k) => `---\nconst a = 'x';\n---\n<p class={\`transition-all ${'p-px ${a} '.repeat(k)}\`}></p>\n`],
  'astro: entity-heavy text': ['tpl', 'A.astro', (k) => `<p class="transition-all" style="transition: width 1s">${'&amp; '.repeat(k)}</p>\n`],
  // CSS, SCSS and Less, through the stylelint plugin
  'css: deep nesting': ['css', 'a.css', (k) => `${'.a:hover { transition: all 1s; '.repeat(k)}${'}'.repeat(k)}\n`],
  'css: many declarations': ['css', 'a.css', (k) => `.a { ${'color: red; '.repeat(k)}transition: width 1s; }\n`],
  'css: many blocks': ['css', 'a.css', (k) => '.a:hover { transition: all 1s; scale: 1.05 }\n'.repeat(k)],
  'css: many blocks, through stylelint': ['stylelint', 'a.css', (k) => '.a:hover { transition: all 1s; scale: 1.05 }\n'.repeat(k)],
  'css: long values': ['css', 'a.css', (k) => `.a { transition: width 1s; font-family: ${'a, '.repeat(k)}b; }\n`],
  'css: long transition lists': ['css', 'a.css', (k) => `.a { transition: ${range(k, (i) => `${['width', 'margin', 'padding-inline-start', 'inset', 'top', 'margin-block'][i % 6]} ${i % 2}s, `)}height 1s; }\n`],
  'css: long whitespace runs': ['css', 'a.css', (k) => `.a { transition: width${' '.repeat(k)}1s${' '.repeat(k)}!x; color: red${' '.repeat(k)}!${' '.repeat(k)}important; }\n`],
  'css: long selectors': ['css', 'a.css', (k) => `.a${':is(.b)'.repeat(k)}:hover { scale: 1.05 }\n${':not('.repeat(k)}${':hover'.repeat(k)}${')'.repeat(k)} { scale: 1.05 }\n`],
  'css: variant chains': ['css', 'a.css', (k) => `.a:hover {\n  @variant ${'not-'.repeat(k)}md {\n    scale: 1.05;\n  }\n}\n.b { transition: width 1s; }\n`],
  'scss: deep nesting': ['css', 'a.scss', (k) => `.a {\n${'&:hover { transition: all 1s; '.repeat(k)}${'}'.repeat(k)}\n}\n`],
  'scss: many blocks with @at-root and interpolation': ['css', 'a.scss', (k) => range(k, (i) => `.a${i}:hover { @at-root .b { scale: 1.05 } &:#{$s} { scale: 1.05 } transition: all 1s; }\n`)],
  'less: deep nesting': ['css', 'a.less', (k) => `${'.a:hover { transition: all 1s; @v: 1s; '.repeat(k)}${'}'.repeat(k)}\n`],
  'markup: many style attributes': ['css', 'a.html', (k) => `${'<p style="transition: width 1s">x</p>\n'.repeat(k)}`],
  'markup: deep nesting with style attributes': ['css', 'a.html', (k) => `${'<i style="transition: width 1s">'.repeat(k)}${'</i>'.repeat(k)}\n`],
  // Tailwind class lists and @apply
  'tailwind: many classes': ['classes', 'A.html', (k) => `<p class="transition-all duration-300 hover:scale-105 ${range(k, (i) => `p-[${i % 64}px] `)}">x</p>`],
  'tailwind: long slot chains': ['classes', 'A.html', (k) => `<p class="transition-all [--tw-duration:var(--tw-x0)] ${range(k, (i) => `[--tw-x${i}:var(--tw-x${i + 1})] `)}">x</p>`],
  'tailwind: many arbitrary variants': ['classes', 'A.html', (k) => `<p class="${'[&:is(.a)]:'.repeat(k)}transition-all [&${':is(.a)'.repeat(k)}:hover]:scale-105 ${range(k, (i) => `[&.v${i % 50}]:hover:scale-105 `)}">x</p>`],
  'tailwind: many variant stacks': ['classes', 'A.html', (k) => `<p class="duration-300 ${range(k, (i) => `[&.v${i}]:transition-all `)}">x</p>`],
  'tailwind: many @apply blocks': ['apply', 'a.css', (k) => range(k, (i) => `.a${i}:hover { @apply transition-all duration-300 scale-105; }\n`)],
  'tailwind: one long @apply': ['apply', 'a.css', (k) => `.a:hover {\n  @apply transition-all duration-300 ${range(k, (i) => `p-[${i % 64}px] `)};\n}\n`],
};

const SYNTAX = { '.scss': 'postcss-scss', '.less': 'postcss-less', '.html': 'postcss-html' };
// A class's utility, its variants taken off (`hover:[&.a]:scale-105!` is `scale-105!`): split at top-level colons.
function utilityOf(token) {
  let depth = 0;
  let cut = 0;
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (c === '[' || c === '(') depth++;
    else if (c === ']' || c === ')') depth--;
    else if (c === ':' && depth === 0) cut = i + 1;
  }
  return token.slice(cut);
}
// The Tailwind build of a list's classes, made once, outside the timed run. A variant changes where a class's
// declarations apply, never what they are, so each class reads its utility's declarations: Tailwind itself never
// compiles a stack of thousands of variants, which is its cost, not this PR's.
async function buildOf(tokens) {
  const compiler = await tailwind.compile('@tailwind utilities;\n');
  const place = () => ({ kind: 'other' });
  const unique = [...new Set(tokens.map(utilityOf))];
  const b = scalingSplit(compiler.build(unique), scalingBaseline(compiler.build([]), place), new Set(unique), place);
  const ranks = new Map([...b.byClass.keys()].map((token, i) => [token, i]));
  return { declsOf: (site) => b.byClass.get(utilityOf(site.token)) ?? [], rank: (token) => ranks.get(utilityOf(token)) ?? -1 };
}

// The run of a family on one text: what it does once, its inputs prepared outside it.
async function prepare(kind, file, text) {
  // the scan of a parse: HTML's parse each run; any other framework's once (a copy of it is scanned afresh each run)
  const template = kind === 'tpl' || kind === 'classes';
  const html = path.extname(file) === '.html';
  const parsed = !template || html ? null : await t.parseTemplate(file, text, project);
  const scan = async () => t.scanOf(html ? await t.parseTemplate(file, text, project) : { ...parsed });
  switch (kind) {
    case 'tpl':
      // the template unit's work: the scan, its markers (comments and style blocks), and the checks
      return async () => {
        const sites = (await scan()).sites;
        markerSourcesOf(html ? await t.parseTemplate(file, text, project) : { ...parsed });
        return t.checkSites(sites, scope).length;
      };
    case 'classes': {
      const build = await buildOf((await scan()).classSites.map((s) => s.token));
      return async () => classMotion((await scan()).classSites, build.declsOf, build.rank, NO_UTILITIES).size;
    }
    case 'css': {
      const syntax = SYNTAX[path.extname(file)];
      const from = path.join(repo, file);
      const parse = () => {
        if (syntax !== 'postcss-less') return (syntax === undefined ? require('postcss') : require(syntax)).parse(text, { from });
        const LessParser = require('postcss-less/lib/LessParser');
        const Input = require('postcss/lib/input');
        const parser = new LessParser(new Input(text, { from }));
        parser.parse();
        return parser.root;
      };
      return async () => {
        const parsed = parse();
        return (parsed.type === 'document' ? parsed.nodes : [parsed]).reduce((n, root) => {
          const read = motionOfRoot(root);
          if ('failed' in read) throw new Error(read.failed);
          return n + read.length;
        }, 0);
      };
    }
    case 'stylelint': {
      const syntax = SYNTAX[path.extname(file)];
      const config = { plugins: [plugin], ...(syntax === undefined ? {} : { customSyntax: require.resolve(syntax) }), rules: Object.fromEntries(MOTION.map((r) => [r, true])) };
      return async () => (await stylelint.lint({ code: text, codeFilename: path.join(repo, file), config })).results[0].warnings.length;
    }
    case 'apply': {
      const postcss = require('postcss');
      const sitesOf = () => applySitesOf(file, postcss.parse(text));
      const build = await buildOf(sitesOf().map((s) => s.token));
      return async () => classMotion(sitesOf(), build.declsOf, build.rank, NO_UTILITIES).size;
    }
    default:
      throw new Error(`unknown kind ${kind}`);
  }
}

// One measure: the run repeated until 30 ms have passed, as ms per run.
async function measure(run) {
  let runs = 0;
  const start = performance.now();
  do {
    await run();
    runs++;
  } while (performance.now() - start < 30);
  return (performance.now() - start) / runs;
}

const [family, sizes] = process.argv.slice(2);
const [kind, file, make] = FAMILIES[family] ?? [];
if (make === undefined) throw new Error(`unknown family ${family}`);
const repeatsFor = (bytes) => {
  const one = make(1).length;
  const unit = make(2).length - one;
  return Math.max(1, Math.round((bytes - (one - unit)) / unit));
};
const runs = [];
// a tool's refusal (a parser's depth limit, izzy-ds's cap on Astro's) is the run's outcome, as a unit's error is
const guarded = (run) => async () => {
  try {
    return await run();
  } catch (err) {
    return `error: ${String(err instanceof Error ? err.message : err).split('\n')[0]}`;
  }
};
for (const target of sizes.split(',').map(Number)) {
  const text = make(repeatsFor(target));
  let run;
  try {
    run = guarded(await prepare(kind, file, text));
  } catch {
    run = guarded(() => t.parseTemplate(file, text, project)); // the parse refuses it: each run is that refusal
  }
  const out = await run(); // the warm-up
  const ms = [await measure(run), await measure(run), await measure(run)].sort((a, b) => a - b)[1];
  runs.push({ bytes: text.length, ms, out });
}
console.log(JSON.stringify({ family, runs }));
