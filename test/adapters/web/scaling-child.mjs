// The child of scaling.slow.test.ts (PR #16 rounds 7 to 9, rows 0, 11 and 13; round 9, row 7): runs one input family at
// each given size, with the sources loaded as they are (`.js` imports resolved to the `.ts` files beside them), and prints
// one JSON line:
// { family, runs: [{ bytes, ms, wall, out }], share }. `ms` is the minimum of five measures of one run, in this thread's
// CPU time (each measure repeats the run for 30 ms of it; the sizes are measured in turn), after a warm-up run, and
// `wall` the same measures' minimum in wall time, what a user waits; `out` what the run gives (its count of findings or
// sites, or `error: …` when a tool refuses the input, as a unit's error would); `share`, of the timed work at the larger
// size, the part with izzy-ds's own code (src/) on the stack (`inclusive`) and in it (`self`), from a CPU profile of more
// runs, three at least and 300 ms of CPU time. Every input is a test input built here.
// Usage: node --max-old-space-size=256 scaling-child.mjs <family> <bytes,bytes,...>
import { existsSync, readFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import v8 from 'node:v8';

// No concurrent on-stack replacement (web source hardening, round 3, the CI failure). On Node 24 (V8 13.6) a function whose
// one call runs a long loop (cssValueText over 200 KB) runs it in OSR code compiled on a background thread, call after
// call, and the CPU profile maps no sample in that code: it puts each one on the caller's frame, this file's. The family
// `value: many function names` had 0% of its samples in src/ on CI, all on the `value` arrow; with OSR compiled on the main
// thread (the same code, compiled synchronously) it has 90%, as on Node 22. Set before any of izzy-ds's code is compiled.
v8.setFlagsFromString('--no-concurrent-osr');

const repo = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));

// Each third-party parser's calls, memoised by their input (PR #16 round 9, row 7): a family's first parse of a text, made
// before the timer, is the parser's real one (a throw included), and every later call of the parser with that input
// returns it. So each timed run calls parseTemplate whole, and everything izzy-ds's own does in it is timed: the nesting
// guards (scriptNesting, astroNesting), the line starts, the Vue script blocks' reading. Only the parser's own call isn't.
const parses = new Map(); // parser and its other arguments -> input text -> { value } or { error }
globalThis.scalingParse = (parser, parse, args, at) => {
  const rest = JSON.stringify(args.filter((_, i) => i !== at));
  let byText = parses.get(`${parser}\u0000${rest}`);
  if (byText === undefined) parses.set(`${parser}\u0000${rest}`, (byText = new Map()));
  let hit = byText.get(args[at]);
  if (hit === undefined) {
    try {
      hit = { value: parse(...args) };
    } catch (error) {
      hit = { error };
    }
    byText.set(args[at], hit);
  }
  if ('error' in hit) throw hit.error;
  return hit.value;
};
// oxc-parser as izzy-ds's sources import it: its parseSync memoised
const memoisedOxc = (url) => `data:text/javascript,${encodeURIComponent(`import * as real from ${JSON.stringify(url)};\nexport * from ${JSON.stringify(url)};\nexport const parseSync = (...args) => globalThis.scalingParse('oxc', real.parseSync, args, 1);\n`)}`;
// a source with an export added, from the loader before this one (so a hook registered earlier, a mutant's, still applies)
const withExport = (loaded, line) => ({ format: loaded.format ?? 'module-typescript', source: `${typeof loaded.source === 'string' ? loaded.source : new TextDecoder().decode(loaded.source)}\n${line}`, shortCircuit: true });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.includes('/src/')) {
      const url = new URL(`${specifier.slice(0, -3)}.ts`, context.parentURL);
      if (existsSync(url)) return { url: url.href, shortCircuit: true };
    }
    if (specifier === 'oxc-parser' && context.parentURL?.includes('/src/')) return { url: memoisedOxc(next(specifier, context).url), shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    // the compiled check's own split of a build into each class's declarations, as the Tailwind check makes it
    if (url.endsWith('/src/adapters/web/source/tailwind-compile.ts')) {
      return { format: 'module-typescript', source: `${readFileSync(fileURLToPath(url), 'utf8')}\nexport { split as scalingSplit, baselineOf as scalingBaseline };`, shortCircuit: true };
    }
    // the stylelint run's own locating of warnings (locateAll; f146d77 has locate, one walk of the file per warning)
    if (url.endsWith('/src/adapters/web/source/stylelint-run.ts')) {
      return withExport(next(url, context), "export const scalingLocateAll = typeof locateAll === 'function' ? locateAll : (parsed, ws, text, starts) => new Map(ws.map((w) => [w, locate(parsed, w, text, starts)]));");
    }
    // each framework compiler's cache, so the child can hand izzy-ds a memoised compiler
    if (/\/src\/adapters\/web\/source\/templates\/(?:astro|svelte|vue)\.ts$/.test(url)) return withExport(next(url, context), 'export { loaded as scalingLoaded };');
    return next(url, context);
  },
});
const require = createRequire(path.join(repo, 'package.json'));
const src = (name) => import(pathToFileURL(path.join(repo, 'src', name)).href);

const t = await src('adapters/web/source/templates/index.ts');
const { markerSourcesOf } = await src('adapters/web/source/templates/markers.ts');
const { addClassExpr, inClassGroup, newScan, rootState } = await src('adapters/web/source/templates/jsx.ts');
const { classifyProject } = await src('adapters/web/project.ts');
const { indexRegistry } = await src('core/registry.ts');
const { classMotion, NO_UTILITIES } = await src('adapters/web/source/tailwind-motion.ts');
const { applySitesOf, registeredProperties, scalingSplit, scalingBaseline } = await src('adapters/web/source/tailwind-compile.ts');
const postcssParse = require('postcss').parse;
const { motionOfRoot } = await src('adapters/web/source/stylelint-plugin.ts');
const { scopePrelude, validKeyframeSelector, validSelector } = await src('adapters/web/source/motion-check.ts');
const { joinKeepsTokens } = await src('adapters/web/source/css-tokens.ts');
const { catalogFindings } = await src('adapters/web/source/copy.ts');
const { cssValueText } = await src('adapters/web/source/css-ident.ts');
const { scalingLocateAll } = await src('adapters/web/source/stylelint-run.ts');
const { lineStarts } = await src('adapters/web/source/lines.ts');
const { loadSyntaxOf } = await src('adapters/web/source/stylelint-config.ts');
const { fingerprintAll } = await src('check/baseline.ts');
const project = { ...classifyProject({}, {}), root: repo, dir: repo };
const scope = { index: indexRegistry({ version: 1, prefix: 'izzy', tokens: [], generated: { web: [], ios: [], android: [] } }), feeds: new Map(), prefix: 'izzy' };
const tailwind = require('tailwindcss');

const range = (k, f) => Array.from({ length: k }, (_, i) => f(i)).join('');

// Each family: a text of k repeats, and what a run does with it, timed whole, its third-party parse apart:
// - tpl: the template unit's work: the scan of the file's parse, its markers (comments, style blocks) and checkSites (the
//   value checks and the motion rules);
// - classes: the scan, then the Tailwind check's own work on its classes: the split of the compiled CSS into each class's
//   declarations (split, against the baseline build's) and the motion rules (classMotion). The classes are compiled as
//   written, variants and all;
// - apply: a stylesheet's @apply classes (applySitesOf), the split and the motion rules, as `classes`;
// - css: the plugin's reading of each root of a stylesheet (motionOfRoot, what its three rules share), on a parse made
//   once (each reading keeps its own guards, so a second reading of a parse does all its work again). A Less one is
//   parsed by postcss-less's own parser, without the walk its `parse` adds afterwards, which looks each node's source up
//   in the whole text (quadratic, and not this PR's code); stylelint is left out, since it stringifies a root
//   recursively (a deep one throws) and isn't this PR's code;
// - reader: the class reader (addClassExpr) on a tree of k nested literal arrays, which no parser hands it this deep
//   (oxc's nesting guard refuses one past 2,000).
// Outside the timer, as third-party work: each framework parser's own call (oxc, Vue's, Svelte's, Astro's), which Svelte's
// own attribute check makes quadratic in one element's attributes, memoised (scalingParse), and Tailwind's compile.
// Everything else parseTemplate does is timed in every run (PR #16 round 9, row 7): the nesting guards, which refuse a
// file past the limit, the line starts and the Vue script blocks' reading. HTML's parse is izzy-ds's own tag-path reading
// (htmlparser2's callbacks), timed whole.
const FAMILIES = {
  // HTML
  'html: deep nesting': ['tpl', 'A.html', (k) => `${'<i class="a" style="color: red">'.repeat(k)}${'</i>'.repeat(k)}`],
  'html: implicitly closed tags': ['tpl', 'A.html', (k) => `<ul>${'<li class="a" style="transition: width 1s">x<p style="color: red">y'.repeat(k)}</ul>`],
  'html: many attributes': ['tpl', 'A.html', (k) => `<p class="transition-all" style="transition: width 1s" ${range(k, (i) => `data-a${i}="x" `)}>x</p>`],
  'html: duplicate attributes': ['tpl', 'A.html', (k) => `<p ${'class="a" style="transition: width 1s" '.repeat(k)}>x</p>`],
  'html: long class list': ['classes', 'A.html', (k) => `<p class="transition-all duration-300 ${'p-px rounded '.repeat(k)}">x</p>`],
  'html: long attribute value': ['tpl', 'A.html', (k) => `<p style="transition: width 1s; font-family: ${'a, '.repeat(k)}b">x</p>`],
  'html: many declarations': ['tpl', 'A.html', (k) => `<p style="${'transition-duration: 1ms; '.repeat(k)}transition-property: width">x</p>`],
  'html: entity-heavy attributes': ['tpl', 'A.html', (k) => `<p class="${'a&amp;b '.repeat(k)}" style="font-family: ${'&quot;a&quot;, '.repeat(k)}b;\ntransition: width 1s">x</p>`],
  'html: multi-code-point entities': ['tpl', 'A.html', (k) => `<p style="--x: ${'&NotEqualTilde;&#x1F600;'.repeat(k)};\ntransition: width 1s">x</p>`],
  'html: long transition list': ['tpl', 'A.html', (k) => `<p style="transition: ${'width 0s, '.repeat(k)}width 1s">x</p>`],
  // JSX
  // JSX: elements nest at most 2,000 deep with the brackets around them (oxc aborts the process past about 5,000 nested
  // brackets), so its deep nesting is of heavier elements; one past the limit is refused
  'jsx: deep nesting': ['tpl', 'A.tsx', (k) => `export const A = () => ${'<i className="a b c d e f g h i j k l m n o p q r s t u v w x y z aa bb cc dd ee ff gg hh ii jj kk ll mm nn oo pp qq rr ss tt" style={{ color: \'red\' }}>'.repeat(k)}${'</i>'.repeat(k)};\n`],
  'jsx: deeper than oxc reads': ['tpl', 'A.tsx', (k) => `export const A = () => ${'<i className="a">'.repeat(k)}${'</i>'.repeat(k)};\n`],
  'jsx: many attributes': ['tpl', 'A.tsx', (k) => `export const A = () => <p className="transition-all" style={{ transition: 'width 1s' }} ${range(k, (i) => `data-a${i}="x" `)}/>;\n`],
  'jsx: duplicate attributes': ['tpl', 'A.tsx', (k) => `export const A = () => <p ${'className="a" style={{ transition: \'width 1s\' }} '.repeat(k)}/>;\n`],
  'jsx: long class list': ['classes', 'A.tsx', (k) => `export const A = () => <p className="transition-all duration-300 ${'p-px rounded '.repeat(k)}" />;\n`],
  'jsx: many holes': ['classes', 'A.tsx', (k) => `export const A = ({ a }) => <p className={\`transition-all ${'p-px ${a} '.repeat(k)}\`} />;\n`],
  'jsx: joined strings': ['classes', 'A.tsx', (k) => `export const A = () => <p className={${range(k, (i) => `'d-${i % 10}' + `)}'transition-all'} />;\n`],
  'jsx: style object': ['tpl', 'A.tsx', (k) => `export const A = () => <p style={{ ${'transitionDuration: \'1ms\', '.repeat(k)}transitionProperty: 'width' }} />;\n`],
  'jsx: many custom properties': ['tpl', 'A.tsx', (k) => `export const A = () => <p style={'transition: width 1s; ${'--x: 1px; '.repeat(k)}'} />;\n`],
  'jsx: long attribute value': ['tpl', 'A.tsx', (k) => `export const A = () => <p style={'transition: width 1s; font-family: ${'a, '.repeat(k)}b'} />;\n`],
  'jsx: template-literal styles beside a marker-like comment': ['tpl', 'A.tsx', (k) => `/* izzy-ds-hole${'-x'.repeat(k)} */\nexport const A = ({ d }) => <>${'<i style={{ transition: `width ${d}ms` }} />'.repeat(Math.ceil(k / 20))}</>;\n`],
  'jsx: many template-literal styles': ['tpl', 'A.tsx', (k) => `// izzy-ds-hole izzy-ds-hole-x\nexport const A = ({ d }) => <>${range(k, (i) => `<i style={{ transition: \`width \${d}ms, height ${i}ms\` }} />`)}</>;\n`],
  'jsx: nested literal arrays, past the guard': ['classes', 'A.tsx', (k) => `import clsx from "clsx"; export const A = () => <i className={clsx(${'['.repeat(k)}"p-[13px]"${']'.repeat(k)})} />;\n`],
  // PR #16 round 10, row 1: a join read once, from its outermost node: a chain of string concat calls, and a chain of
  // concat calls on a long `+` join
  'jsx: chained concat': ['classes', 'A.tsx', (k) => `export const A = () => <p className={"x"${'.concat(" y")'.repeat(k)}} />;\n`],
  'jsx: mixed + and concat chain': ['classes', 'A.tsx', (k) => `export const A = () => <p className={("x"${' + " a"'.repeat(k)})${'.concat(" y")'.repeat(k)}} />;\n`],
  // PR #16 round 9, row 1: shared style objects, each spreading the one before twice (2^k paths to the first)
  'jsx: shared style objects': ['tpl', 'A.tsx', (k) => `const a0 = { transition: 'width 1s', padding: '13px' };\n${range(k, (i) => `const a${i + 1} = { ...a${i}, ...a${i} };\n`)}export const A = () => <><i style={a${k}} /><b style={{ ...a${k}, transition: 'all 1s' }} /></>;\n`],
  // Hardening row 6: chains of operators, which nest oxc's tree as brackets do (it aborts the process at 16,900 `a=` and
  // 11,248 `()=>`); one past 28,000 units of cost (nesting.ts MAX_CHAIN) is refused, ordinary code is read in linear time
  'jsx: a long assignment chain': ['tpl', 'A.tsx', (k) => `x = ${'a='.repeat(k)}1;\n`],
  'jsx: a long chain of arrow functions': ['tpl', 'A.tsx', (k) => `x = ${'()=>'.repeat(k)}1;\n`],
  'jsx: many statements of operators': ['tpl', 'A.tsx', (k) => `${'x = a + b * c ? d : e;\n'.repeat(k)}export const A = () => <p style={{ transition: 'width 1s' }} />;\n`],
  'jsx: statements of operators without semicolons': ['tpl', 'A.tsx', (k) => `${'const a = b + c * d\nlet e = f ? g : h\n'.repeat(k)}export const A = () => <p style={{ transition: 'width 1s' }} />;\n`],
  'jsx: operators ending lines of one statement': ['tpl', 'A.tsx', (k) => `x = 1 +\n${'2 +\n'.repeat(Math.min(k, 5000))}3;\n${'y = a\n'.repeat(k)}export const A = () => <p style={{ transition: 'width 1s' }} />;\n`],
  // Vue
  'vue: deep nesting': ['tpl', 'A.vue', (k) => `<template>${'<i class="a" style="color: red">'.repeat(k)}${'</i>'.repeat(k)}</template>\n`],
  'vue: implicitly closed tags': ['tpl', 'A.vue', (k) => `<template><ul>${'<li class="a" style="transition: width 1s">x'.repeat(k)}</ul></template>\n`],
  'vue: many attributes': ['tpl', 'A.vue', (k) => `<template><p class="transition-all" style="transition: width 1s" ${range(k, (i) => `data-a${i}="x" `)}></p></template>\n`],
  'vue: long class list': ['classes', 'A.vue', (k) => `<template><p class="transition-all duration-300 ${'p-px rounded '.repeat(k)}"></p></template>\n`],
  'vue: many holes': ['classes', 'A.vue', (k) => `<template><p :class="['transition-all', ${'a, '.repeat(k)}'p-px']"></p></template>\n`],
  'vue: many declarations': ['tpl', 'A.vue', (k) => `<template><p style="${'transition-duration: 1ms; '.repeat(k)}transition-property: width"></p></template>\n`],
  'vue: entity-heavy attributes': ['tpl', 'A.vue', (k) => `<template><p class="${'a&amp;b '.repeat(k)}" style="font-family: ${'&quot;a&quot;, '.repeat(k)}b;\ntransition: width 1s"></p></template>\n`],
  'vue: multi-code-point entities': ['tpl', 'A.vue', (k) => `<template><p style="--x: ${'&NotEqualTilde;&#x1F600;'.repeat(k)};\ntransition: width 1s"></p></template>\n`],
  'vue: template-literal styles beside a marker-like comment': ['tpl', 'A.vue', (k) => `<template><!-- izzy-ds-hole${'-x'.repeat(k)} -->${'<i :style="{ transition: `width ${d}ms` }"></i>'.repeat(Math.ceil(k / 20))}</template>\n`],
  'vue: nested literal arrays, past the guard': ['classes', 'A.vue', (k) => `<template><i :class="${'['.repeat(k)}'p-[13px]'${']'.repeat(k)}"></i></template>\n`],
  // PR #16 round 9, row 7: a script block, whose nesting guard runs in every timed run
  'vue: long script block': ['tpl', 'A.vue', (k) => `<script setup>\n${range(k, (i) => `const r${i} = { a: [${i}, (${i})] };\n`)}</script>\n<template><p :style="{ transition: 'width 1s' }"></p></template>\n`],
  // Hardening row 5: Vue's own v-for pattern is cubic on a long run of whitespace; izzy-ds refuses such a value before the
  // compiler sees it (vue.ts longForValue), and screens every other v-for value in one pass
  'vue: a v-for value of whitespace': ['tpl', 'A.vue', (k) => `<template><li v-for="a${' '.repeat(k)}x"></li></template>\n`],
  // round 3, finding 6: a v-for value with no alias (quadratic in Vue's pattern), refused; and a long one with an alias, read
  'vue: a v-for value with no alias': ['tpl', 'A.vue', (k) => `<template><li v-for="${'a '.repeat(k)}x"></li></template>\n`],
  'vue: a long v-for value with an alias': ['tpl', 'A.vue', (k) => `<template><li v-for="x in [${'1, '.repeat(k)}2]" :class="x"></li></template>\n`],
  'vue: many v-for values': ['tpl', 'A.vue', (k) => `<template>${'<li v-for="(item, i) in items" :key="i"></li>'.repeat(k)}</template>\n`],
  'vue: many v-for values with long runs under the limit': ['tpl', 'A.vue', (k) => `<template>${`<li v-for="a${' '.repeat(250)}in items"></li>`.repeat(k)}</template>\n`],
  'vue: many v-for attributes without a closing quote': ['tpl', 'A.vue', (k) => `<template><li v-for='${'<i v-for="a '.repeat(k)}</template>\n`],
  // Svelte
  'svelte: deep nesting': ['tpl', 'A.svelte', (k) => `${`<i class="${'a '.repeat(200)}" style="color: red">`.repeat(k)}${'</i>'.repeat(k)}\n`],
  'svelte: deeper than its parser reads': ['tpl', 'A.svelte', (k) => `${'<i class="a">'.repeat(k)}${'</i>'.repeat(k)}\n`],
  'svelte: implicitly closed tags': ['tpl', 'A.svelte', (k) => `<ul>${'<li class="a" style="transition: width 1s">x'.repeat(k)}</ul>\n`],
  // an element has at most 9,000 attributes here: Svelte's own check of them is quadratic, and izzy-ds refuses an element past
  // 10,000 (hardening row 7; the families after this one)
  'svelte: many attributes': ['tpl', 'A.svelte', (k) => `<p class="transition-all" style="transition: width 1s" ${range(Math.min(k, 9000), (i) => `data-a${i}="x" `)}></p>\n`],
  'svelte: more attributes than Svelte reads': ['tpl', 'A.svelte', (k) => `<p ${range(k, (i) => `d${i} `)}></p>\n`],
  'svelte: many elements of many attributes': ['tpl', 'A.svelte', (k) => `${`<p class="transition-all" ${range(500, (i) => `data-a${i}="x" `)}></p>\n`.repeat(k)}`],
  'svelte: attributes holding braces and quotes': ['tpl', 'A.svelte', (k) => `<p ${range(Math.min(k, 9000), (i) => `t${i}="{a > ${i} ? '}' : "<"} x" `)}></p>\n`],
  'svelte: many script tags': ['tpl', 'A.svelte', (k) => `${'<script>let a = 1;</script>\n'.repeat(k)}`],
  'svelte: text expressions with braces and quotes': ['tpl', 'A.svelte', (k) => `<p>${"{a > b ? '}' : \"{\"} <i></i> ".repeat(k)}</p>\n`],
  'svelte: long class list': ['classes', 'A.svelte', (k) => `<p class="transition-all duration-300 ${'p-px rounded '.repeat(k)}"></p>\n`],
  'svelte: many holes in a class': ['classes', 'A.svelte', (k) => `<p class="transition-all ${'p-{a} q '.repeat(k)}"></p>\n`],
  'svelte: many holes in a style': ['tpl', 'A.svelte', (k) => `<p style="transition: width 1s; ${'color: {c}; '.repeat(k)}"></p>\n`],
  'svelte: long attribute value': ['tpl', 'A.svelte', (k) => `<p style="transition: width 1s; color: ${'a {c} '.repeat(k)}"></p>\n`],
  'svelte: entity-heavy attributes': ['tpl', 'A.svelte', (k) => `<p style="font-family: ${'&quot;a&quot;, '.repeat(k)}b;\ntransition: width 1s; color: {c}"></p>\n`],
  'svelte: multi-code-point entities': ['tpl', 'A.svelte', (k) => `<p style="--x: ${'&NotEqualTilde;&#x1F600;'.repeat(k)};\ntransition: width 1s; color: {c}"></p>\n`],
  // Astro: elements nest at most 2,000 deep (its compiler aborts the process past about 5,000), so its deep nesting is of
  // heavier elements; one past the limit is refused, as the next families show
  'astro: deep nesting': ['tpl', 'A.astro', (k) => `${range(k, () => '<div class="a b c d e f g h i j k l m n" style="color: red; padding: 0" data-x="yyyyyyyyyyyyyyyyyyyy">')}${'</div>'.repeat(k)}\n`],
  'astro: deeper than the compiler can parse': ['tpl', 'A.astro', (k) => `${'<i class="a b c d e f g">'.repeat(k)}${'</i>'.repeat(k)}\n`],
  'astro: implicitly closed tags': ['tpl', 'A.astro', (k) => `<ul>${'<li class="a">x'.repeat(k)}</ul>\n`],
  // PR #16 round 9, row 2: void and raw-text names spelled with capitals are components, which nest
  'astro: uppercase void-name components': ['tpl', 'A.astro', (k) => `${'<BR class="a">'.repeat(k)}${'</BR>'.repeat(k)}\n`],
  'astro: frontmatter type arguments': ['tpl', 'A.astro', (k) => `---\ninterface Row { id: number }\n${range(k, (i) => `const r${i}: Array<Row> = [];\n`)}---\n<p style="transition: width 1s">x</p>\n`],
  'astro: many attributes': ['tpl', 'A.astro', (k) => `<p class="transition-all" style="transition: width 1s" ${range(k, (i) => `data-a${i}="x" `)}></p>\n`],
  'astro: duplicate attributes': ['tpl', 'A.astro', (k) => `<p ${'class="a" style="transition: width 1s" '.repeat(k)}></p>\n`],
  'astro: long class list': ['classes', 'A.astro', (k) => `<p class="transition-all duration-300 ${'p-px rounded '.repeat(k)}"></p>\n`],
  'astro: many holes': ['classes', 'A.astro', (k) => `---\nconst a = 'x';\n---\n<p class={\`transition-all ${'p-px ${a} '.repeat(k)}\`}></p>\n`],
  'astro: a long chain in the frontmatter': ['tpl', 'A.astro', (k) => `---\nx = ${'a='.repeat(k)}1;\n---\n<p class="a">x</p>\n`],
  // Hardening round 2, row 12: the same chains in an expression of the markup
  'astro: a long chain in a markup expression': ['tpl', 'A.astro', (k) => `<p class="a">{x = ${'a='.repeat(k)}1}</p>\n`],
  'astro: a long chain in an attribute expression': ['tpl', 'A.astro', (k) => `<p class={x = ${'()=>'.repeat(k)}1}>x</p>\n`],
  // CSS, SCSS and Less, through the stylelint plugin's reading
  'css: deep nesting': ['css', 'a.css', (k) => `${'.a:hover { transition: all 1s; '.repeat(k)}${'}'.repeat(k)}\n`],
  'css: many declarations': ['css', 'a.css', (k) => `.a { ${'color: red; '.repeat(k)}transition: width 1s; }\n`],
  'css: many blocks': ['css', 'a.css', (k) => '.a:hover { transition: all 1s; scale: 1.05 }\n'.repeat(k)],
  'css: long values': ['css', 'a.css', (k) => `.a { transition: width 1s; font-family: ${'a, '.repeat(k)}b; }\n`],
  'css: long transition lists': ['css', 'a.css', (k) => `.a { transition: ${range(k, (i) => `${['width', 'margin', 'padding-inline-start', 'inset', 'top', 'margin-block'][i % 6]} ${i % 2}s, `)}height 1s; }\n`],
  'css: long whitespace runs': ['css', 'a.css', (k) => `.a { transition: width${' '.repeat(k)}1s${' '.repeat(k)}!x; color: red${' '.repeat(k)}!${' '.repeat(k)}important; }\n`],
  'css: long selectors': ['css', 'a.css', (k) => `.a${':is(.b)'.repeat(k)}:hover { scale: 1.05 }\n${':not('.repeat(k)}${':hover'.repeat(k)}${')'.repeat(k)} { scale: 1.05 }\n`],
  'css: quoted selectors': ['css', 'a.css', (k) => range(k, (i) => `.a[data-x='(:hover${i}']:hover { scale: 1.05 }\n`)],
  // one long valid selector of unquoted attribute selectors, and one a browser drops (its last value is no identifier)
  'css: long attribute selectors': ['css', 'a.css', (k) => `.a${range(k, (i) => `[data-x${i}|=v${i}]`)}:hover { scale: 1.05 }\n.b${range(k, (i) => `[ns|x${i}=v${i} i]`)}[data-y=1]:hover { scale: 1.05 }\n`],
  'css: variant chains': ['css', 'a.css', (k) => `.a:hover {\n  @variant ${'not-'.repeat(k)}md {\n    scale: 1.05;\n  }\n}\n.b { transition: width 1s; }\n`],
  // PR #16 round 10, row 2: escapes before comments in a stylesheet's selector (Codex's selector-cost input)
  'css: comments and escapes in selectors': ['css', 'a.css', (k) => `.${'\\\\'.repeat(k)}${'/**/'.repeat(k)}:hover { scale: 1.05 }\n`],
  // PR #16 round 10: validSelector on CSS tokens (css-tokens.ts), on inputs that stress a tokenizer
  'selector: escapes before comments': ['selector', '', (k) => `.${'\\\\'.repeat(k)}${'/**/'.repeat(k)}:hover`],
  'selector: one long comment': ['selector', '', (k) => `.a/*${'x'.repeat(k)}*/:hover`],
  'selector: unclosed comment': ['selector', '', (k) => `.a:hover /*${'x'.repeat(k)}`],
  'selector: unclosed string': ['selector', '', (k) => `[data-x='${'a'.repeat(k)}`],
  'selector: strings with escapes': ['selector', '', (k) => `${range(k, (i) => `[data-x${i}='\\'a\\\\']`)}:hover`],
  // PR #16 round 10, row 18: the functional pseudo-classes' own arguments, read on tokens
  'selector: nth, lang and dir arguments': ['selector', '', (k) => `li${range(k, (i) => `:nth-child(${i % 9}n+${i % 7} of .a${i % 10}):lang(x${i % 10}):dir(rtl)`)}:hover`],
  // PR #16 round 10, row 18: a build's many @property rules, read by registeredProperties
  'tailwind: many @property rules': ['properties', '', (k) => range(k, (i) => `@property --p${i} { syntax: "*"; inherits: false; initial-value: ${i % 100}px; }\n`)],
  // PR #16 round 11, row 9: the paths the round reads whole. Keyframe selectors (validKeyframeSelector), plain and with
  // comments between a range name and its percentage
  'keyframes: many range selectors': ['keyframes', '', (k) => `${range(k, (i) => `entry ${i % 300}%, `)}to`],
  'keyframes: commented range selectors': ['keyframes', '', (k) => `${range(k, (i) => `cover/**/${i % 300}%/**/, `)}from`],
  // @scope preludes (scopePrelude): long lists, deep parentheses, many comments, and a stylesheet of them
  'scope: long prelude lists': ['scope', '', (k) => `(${range(k, (i) => `.scope-start-${i % 100}, `)}.z) to (${range(k, (i) => `> .scope-limit-${i % 100}, `)}.y)`],
  'scope: deep parentheses in a prelude': ['scope', '', (k) => `(${':is('.repeat(k)}.a${')'.repeat(k)}) to (.b)`],
  'scope: comments around to': ['scope', '', (k) => `(.a)${' /**/'.repeat(k)} to${' /**/'.repeat(k)} (.b)`],
  'css: many @scope rules': ['css', 'a.css', (k) => range(k, (i) => `@scope (.a${i}) /**/ TO /**/ (.c${i}) { .b:hover { transition: width 1s; scale: 1.05 } }\n`)],
  // registrations nested deep (registeredProperties' ancestry): one @property at every level of k @supports
  'tailwind: nested @property rules': ['properties', '', (k) => `${range(k, (i) => `@supports (x: ${i}) { @property --p${i} { syntax: "*"; inherits: false; initial-value: 0s; } `)}${'}'.repeat(k)}`],
  // slots on one long cycle through fallbacks (cyclicSlots), and many substitutions with whitespace at their boundaries
  'tailwind: a fallback cycle': ['classes', 'A.html', (k) => `<p class="[transition:all_var(--a0)] ${range(k, (i) => `[--a${i}:var(--z,var(--a${(i + 1) % k}))] `)}">x</p>`],
  'tailwind: substitution boundaries': ['classes', 'A.html', (k) => `<p class="[transition:all${range(k, (i) => `_var(--x${i % 64},_${i % 9}s)`)}] ${range(64, (i) => `[--x${i}:initial] `)}">x</p>`],
  'tokens: whitespace at join boundaries': ['join', '', (k) => range(k, (i) => `a${i % 10} |  b${i % 10}| `)],
  // PR #16 round 12, rows 1, 2 and 4: nested helper calls (each read once: the walker skips what a class expression read),
  // the same tree as a touching join operand (none of it read), and one long @layer name with comments between its parts.
  // Each level holds 40 classes, so 200 KB stays under the nesting guard's 2,000 levels.
  'jsx: nested helper calls': ['tpl', 'A.tsx', (k) => `export const A = () => <p className={${`cn("${range(40, (i) => `c${i} `)}", `.repeat(k)}cn("p-[13px]")${')'.repeat(k)}} />;\n`],
  'jsx: helpers in a touching join operand': ['tpl', 'A.tsx', (k) => `export const A = () => <p className={"x" + ${`cn("${range(40, (i) => `c${i} `)}", `.repeat(k)}cn("p-[13px]")${')'.repeat(k)}} />;\n`],
  // templates nested in each other's holes, a helper at the bottom: each template's holes read once (found testing row 2)
  'jsx: nested template holes': ['tpl', 'A.tsx', (k) => `export const A = () => <p className={${`\`a${' x'.repeat(100)} \${`.repeat(k)}cn("p-[13px]")${'}\`'.repeat(k)}} />;\n`],
  // PR #16 round 14, row 1: a touching helper whose template literals' holes hold helpers that touch their text, nested:
  // read silently once, each nested helper marked, so the walker, meeting each template again, reads none again
  'jsx: touching helpers in touching template holes': ['tpl', 'A.tsx', (k) => `export const A = () => <p className={"x" + ${`cn(\`${range(60, (i) => `c${i} `)}a\${`.repeat(k)}cn("p-[13px]")${'}`)'.repeat(k)}} />;\n`],
  // PR #16 round 13, rows 1 to 3: a catalog's location pass, deep with long keys and wide; one custom property set by
  // many classes; helpers in a helper's template literal holes
  'catalog: deep nesting with long keys': ['catalog', '', (k) => `${`{"m":"Hello!","n":"Hello!","${'a'.repeat(57)}":`.repeat(k)}"Hello!"${'}'.repeat(k)}`],
  'catalog: wide catalogs': ['catalog', '', (k) => `{${range(k, (i) => `"key-${i}":"Hello ${i}!",`)}"end":"x"}`],
  'tailwind: repeated setters of one custom property': ['classes', 'A.html', (k) => `<p class="[transition:all_1s] ${'scale-0 '.repeat(k)}">x</p>`],
  'jsx: helper template holes': ['tpl', 'A.tsx', (k) => `function cn(...x) { return x.join(" "); }\nexport const A = () => <p className={cn(\`${range(k, (i) => `a${i % 64} \${cn("p-[${i % 64}px]")} `)}\`)} />;\n`],
  'css: long @layer names': ['css', 'a.css', (k) => `@layer ${range(k, (i) => `l${i % 100}/**/.`)}z { .a:hover { transition: width 1s; scale: 1.05 } }\n`],
  'scss: deep nesting': ['css', 'a.scss', (k) => `.a {\n${'&:hover { transition: all 1s; '.repeat(k)}${'}'.repeat(k)}\n}\n`],
  'scss: many blocks with @at-root and interpolation': ['css', 'a.scss', (k) => range(k, (i) => `.a${i}:hover { @at-root .b { scale: 1.05 } &:#{$s} { scale: 1.05 } transition: all 1s; }\n`)],
  'less: deep nesting': ['css', 'a.less', (k) => `${'.a:hover { transition: all 1s; @v: 1s; '.repeat(k)}${'}'.repeat(k)}\n`],
  // a markup file's roots: each style attribute's, which the template pass judges (the plugin skips it), and each
  // <style> block's, which the plugin judges
  'markup: many style attributes and blocks': ['css', 'a.html', (k) => `${'<p style="transition: width 1s">x</p><style>.a:hover { transition: all 1s; scale: 1.05 }</style>\n'.repeat(k)}`],
  'markup: deep nesting with style attributes': ['css', 'a.html', (k) => `${'<i style="transition: width 1s">'.repeat(k)}<style>${'.a:hover { transition: all 1s; '.repeat(k)}${'}'.repeat(k)}</style>${'</i>'.repeat(k)}\n`],
  // Tailwind class lists and @apply
  'tailwind: many classes': ['classes', 'A.html', (k) => `<p class="transition-all duration-300 hover:scale-105 ${range(k, (i) => `p-[${i % 64}px] `)}">x</p>`],
  'tailwind: variant-prefixed classes': ['classes', 'A.html', (k) => `<p class="transition-all duration-300 ${range(k, (i) => `md:hover:p-[${i % 64}px] dark:focus:m-[${i % 64}px] `)}">x</p>`],
  'tailwind: long slot chains': ['classes', 'A.html', (k) => `<p class="transition-all [--tw-duration:var(--tw-x0)] ${range(k, (i) => `[--tw-x${i}:var(--tw-x${i + 1})] `)}">x</p>`],
  'tailwind: many arbitrary variants': ['classes', 'A.html', (k) => `<p class="transition-all [&${':is(.a)'.repeat(Math.min(k, 200))}:hover]:scale-105 ${range(k, (i) => `[&.v${i}]:hover:scale-105 `)}">x</p>`],
  'tailwind: quoted arbitrary selectors': ['classes', 'A.html', (k) => `<p class="transition-all ${range(k, (i) => `[&[data-x='(:hover${i}']]:hover:scale-105 `)}">x</p>`],
  'tailwind: many variant stacks': ['classes', 'A.html', (k) => `<p class="duration-300 ${range(k, (i) => `[&.v${i}]:transition-all `)}">x</p>`],
  'tailwind: nested literal arrays, read': ['reader', '', (k) => '['.repeat(k)],
  'tailwind: many @apply blocks': ['apply', 'a.css', (k) => range(k, (i) => `.a${i}:hover { @apply transition-all duration-300 scale-105; }\n`)],
  'tailwind: one long @apply': ['apply', 'a.css', (k) => `.a:hover {\n  @apply transition-all duration-300 ${range(k, (i) => `p-[${i % 64}px] `)};\n}\n`],
  'tailwind: sibling @apply rules': ['apply', 'a.css', (k) => `.a:hover {\n${'  @apply p-px;\n'.repeat(k)}  @apply transition-all duration-300 scale-105;\n}\n`],
  'tailwind: nested @apply rules': ['apply', 'a.css', (k) => `${'.a{@apply p-px;'.repeat(k)}${'}'.repeat(k)}\n`],
  // Hardening row 3: cssValueText on a value of many function names (it sliced each name out of a rope of the whole text)
  'value: many function names': ['value', '', (k) => 'a(b) '.repeat(k)],
  'value: many escaped function names and url()s': ['value', '', (k) => 'r\\67 b(1) url(x) '.repeat(k)],
  // Hardening row 4: the stylelint run's locating of its warnings: one in every declaration of a file, and 40 on the one
  // declaration at the bottom of a deep nesting (its symbol is the whole chain of enclosing rules)
  'stylelint: a warning in every declaration': ['locate', 'a.css', (k) => '.a { padding: 13px; }\n'.repeat(k)],
  'stylelint: warnings deep in a nesting': ['locate', 'deep.css', (k) => `${'.a { margin: 1px; '.repeat(k)}padding: 13px;${' }'.repeat(k)}\n`],
  // Hardening row 8 and round 2, row 11: postcss-less's own `parse` is quadratic (its walk looks each node's source up in the
  // whole text); the kit's syntax does that walk by arithmetic, so a Less source of any size parses in linear time.
  'less: parse through the kit\'s syntax': ['lessparse', 'a.less', (k) => '.a:hover { transition: all 1s; @v: 1s; } // note\n'.repeat(k)],
  // round 3, finding 3: a quoted comment makes postcss-less's parser retokenize the rest of the text, which it copies; the
  // kit's parser reads it as a slice
  'less: quoted comments through the kit\'s syntax': ['lessparse', 'a.less', (k) => "// don't\n.a { c: d; } // it's\n".repeat(k)],
  // PR #16 round 10, rows 6 and 7: a transition value of many var() references, read on tokens
  'tailwind: many var() references': ['classes', 'A.html', (k) => `<p class="[transition:all_${range(k, (i) => `var(--x${i % 64})_`)}1s] [--x0:0s]">x</p>`],
};

const SYNTAX = { '.scss': 'postcss-scss', '.less': 'postcss-less', '.html': 'postcss-html' };
const place = () => ({ kind: 'other' });
// Tailwind's compile of a list's classes, as written, and of none (the baseline): third-party work, made before the run,
// with the custom properties it registers, which the compile step reads (PR #16 round 9, second follow-up)
async function compiled(tokens) {
  const compiler = await tailwind.compile('@tailwind utilities;\n');
  const unique = [...new Set(tokens)];
  const css = compiler.build(unique);
  return { unique, css, none: compiler.build([]), properties: registeredProperties(require('postcss').parse(css)) };
}
// the Tailwind check's own work on a compile: the baseline and the split into each class's declarations, then the motion
// rules on the class sites
function judge(sites, build) {
  const b = scalingSplit(build.css, scalingBaseline(build.none, place), new Set(build.unique), place);
  const ranks = new Map([...b.byClass.keys()].map((token, i) => [token, i]));
  return classMotion(sites, (site) => b.byClass.get(site.token) ?? [], (token) => ranks.get(token) ?? -1, NO_UTILITIES, build.properties).size;
}

// The run of a family on one text: what it does once, its third-party inputs prepared outside it.
async function prepare(kind, file, text) {
  const template = kind === 'tpl' || kind === 'classes';
  // the parser's real parse (a refusal throws here), then parseTemplate whole in each run, scanned afresh (scanOf keeps
  // one scan per parse), its third-party parser's call memoised
  if (template) await t.parseTemplate(file, text, project);
  const parse = () => t.parseTemplate(file, text, project);
  switch (kind) {
    case 'tpl':
      return async () => {
        const p = await parse();
        const sites = t.scanOf(p).sites;
        markerSourcesOf(p);
        return t.checkSites(sites, scope).length;
      };
    case 'classes': {
      const build = await compiled(t.scanOf(await parse()).classSites.map((s) => s.token));
      return async () => judge(t.scanOf(await parse()).classSites, build);
    }
    case 'apply': {
      const postcss = require('postcss');
      const root = postcss.parse(text);
      const build = await compiled(applySitesOf(file, root).map((s) => s.token));
      return async () => judge(applySitesOf(file, root), build);
    }
    case 'css': {
      const syntax = SYNTAX[path.extname(file)];
      const from = path.join(repo, file);
      const parseCss = () => {
        if (syntax !== 'postcss-less') return (syntax === undefined ? require('postcss') : require(syntax)).parse(text, { from });
        const LessParser = require('postcss-less/lib/LessParser');
        const Input = require('postcss/lib/input');
        const parser = new LessParser(new Input(text, { from }));
        parser.parse();
        return parser.root;
      };
      const root = parseCss();
      const roots = root.type === 'document' ? root.nodes : [root];
      return async () => roots.reduce((n, r) => {
        const read = motionOfRoot(r);
        if ('failed' in read) throw new Error(read.failed);
        return n + read.length;
      }, 0);
    }
    case 'selector':
      return async () => (validSelector(text) ? 1 : 0);
    case 'locate': {
      const parsed = postcssParse(text); // postcss's parse, third-party, made once
      const starts = lineStarts(text);
      const decls = [];
      parsed.walkDecls((d) => void decls.push(d));
      const at = file.startsWith('deep') ? Array.from({ length: 40 }, () => decls.at(-1)) : decls;
      const warnings = at.map((d) => ({ line: d.source.start.line, column: d.source.start.column, rule: 'izzy-ds/registry-only', text: 'm (izzy-ds/registry-only)', severity: 'error' }));
      return async () => {
        let n = 0;
        for (const place of scalingLocateAll(parsed, warnings, text, starts).values()) n += place.symbol.length + place.snippet.length;
        return n;
      };
    }
    case 'lessparse': {
      const syntax = await loadSyntaxOf(repo, 'less'); // the kit's Less syntax: postcss-less's parser, read linearly
      return async () => syntax.parse(text, { from: path.join(repo, file) }).nodes.length;
    }
    case 'value':
      return async () => cssValueText(text).text.length;
    case 'keyframes':
      return async () => (validKeyframeSelector(text) ? 1 : 0);
    case 'catalog': {
      const json = JSON.parse(text); // the parse, V8's, made once
      // the reader and the fingerprints the run takes of its findings (PR #16 round 14, row 6: they ran out of heap)
      return async () => fingerprintAll(catalogFindings({ file: 'en.json', locale: 'en', keep: [] }, text, json)).size;
    }
    case 'scope':
      return async () => (scopePrelude(text) === null ? 0 : 1);
    case 'join': {
      const parts = text.split('|'); // the split, made once
      return async () => (joinKeepsTokens(parts) ? 1 : 0);
    }
    case 'properties': {
      const root = postcssParse(text); // postcss's parse, third-party, made once
      return async () => registeredProperties(root).size;
    }
    case 'reader': {
      // the tree, built before the run
      const k = text.length;
      let node = { type: 'Literal', value: 'p-[13px]', start: 0, end: 10 };
      for (let i = 1; i <= k; i++) node = { type: 'ArrayExpression', elements: [node, { type: 'Literal', value: `c${i % 64}`, start: i * 2, end: i * 2 + 1 }], start: 0, end: 10 };
      return async () => {
        const sites = [];
        const scan = newScan('A.tsx', ' '.repeat(2 * k + 4), { consts: new Map(), objects: new Map() }, '', undefined, { sites });
        inClassGroup(scan, 0, () => addClassExpr(scan, node, 0, rootState()), true);
        return sites.length;
      };
    }
    default:
      throw new Error(`unknown kind ${kind}`);
  }
}

// This thread's CPU time, in ms: the child's own work, never the time other processes held its core, which on a loaded
// machine stretches a larger input's runs more than a smaller one's (PR #16 round 8, row 13: a 200 KB run took 3.3 times
// its usual wall time where a 50 KB one took 1.5). Wall time where Node has no thread clock.
const clock = typeof process.threadCpuUsage === 'function' ? () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
} : () => performance.now();

// One measure: the run repeated until 30 ms of CPU time have passed, as CPU and wall ms per run.
async function measure(run) {
  let runs = 0;
  const start = clock();
  const wallStart = performance.now();
  do {
    await run();
    runs++;
  } while (clock() - start < 30);
  return { cpu: (clock() - start) / runs, wall: (performance.now() - wallStart) / runs };
}

// The share of a run's CPU samples with izzy-ds's own code on the stack (inclusive) and on top of it (self), of the samples
// in code: the garbage collector's are counted apart (`gc`), since a profile puts them on no code's stack, though the
// timed code's allocations cause them (20% to 40% of a string-heavy family's samples, which otherwise made its share
// swing about the half).
async function shareOf(run) {
  const session = new Session();
  session.connect();
  await session.post('Profiler.enable');
  await session.post('Profiler.setSamplingInterval', { interval: 100 });
  await session.post('Profiler.start');
  // at least 300 ms of CPU time, about 2,000 samples: three runs of a 2 ms family gave a few dozen, and a share that
  // swung from 48% to 83% between test runs
  const start = clock();
  let runs = 0;
  do {
    await run();
    runs++;
  } while (runs < 3 || clock() - start < 300);
  const { profile } = await session.post('Profiler.stop');
  session.disconnect();
  const ours = (node) => node.callFrame.url.includes('/src/');
  const harness = (node) => node.callFrame.url === import.meta.url;
  const parent = new Map();
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const inclusive = new Map(); // node id -> whether a frame of ours is at it or above it
  const under = (id) => {
    const path = [];
    let at = id;
    while (at !== undefined && !inclusive.has(at)) {
      path.push(at);
      at = parent.get(at);
    }
    let found = at === undefined ? false : inclusive.get(at);
    for (let i = path.length - 1; i >= 0; i--) {
      found = found || ours(byId.get(path[i]));
      inclusive.set(path[i], found);
    }
    return inclusive.get(id);
  };
  let total = 0;
  let mine = 0;
  let self = 0;
  let gc = 0;
  let own = 0;
  for (const id of profile.samples) {
    const node = byId.get(id);
    if (node.callFrame.functionName === '(idle)' || node.callFrame.functionName === '(program)') continue;
    if (node.callFrame.functionName === '(garbage collector)') {
      gc++;
      continue;
    }
    total++;
    if (under(id)) mine++;
    if (ours(node)) self++;
    if (harness(node)) own++;
  }
  return { inclusive: total === 0 ? 0 : mine / total, self: total === 0 ? 0 : self / total, gc: gc / Math.max(1, gc + total), harness: total === 0 ? 0 : own / total, samples: total };
}

// Each framework compiler as izzy-ds loads it, its parse memoised (scalingParse), in izzy-ds's own cache of it.
const COMPILERS = {
  '.astro': ['adapters/web/source/templates/astro.ts', 'loadAstro', 'astro'],
  '.svelte': ['adapters/web/source/templates/svelte.ts', 'loadSvelte', 'svelte'],
  '.vue': ['adapters/web/source/templates/vue.ts', 'loadVue', 'vue'],
};
async function memoiseCompiler(file) {
  const entry = COMPILERS[path.extname(file)];
  if (entry === undefined) return;
  const [module, loader, parser] = entry;
  const m = await src(module);
  const real = await m[loader](project);
  m.scalingLoaded.set(project.dir, Promise.resolve({ parse: (...args) => globalThis.scalingParse(parser, (...a) => real.parse(...a), args, 0) }));
}

const [family, sizes] = process.argv.slice(2);
const [kind, file, make] = FAMILIES[family] ?? [];
if (make === undefined) throw new Error(`unknown family ${family}`);
await memoiseCompiler(file);
const repeatsFor = (bytes) => {
  const one = make(1).length;
  const unit = make(2).length - one;
  return Math.max(1, Math.round((bytes - (one - unit)) / unit));
};
const runs = [];
let share = null;
// a tool's refusal (a parser's depth limit, izzy-ds's nesting guard) is the run's outcome, as a unit's error is
const guarded = (run) => async () => {
  try {
    return await run();
  } catch (err) {
    return `error: ${String(err instanceof Error ? err.message : err).split('\n')[0]}`;
  }
};
const targets = sizes.split(',').map(Number);
const sized = [];
for (const target of targets) {
  const text = make(repeatsFor(target));
  let prepared = null;
  try {
    prepared = await prepare(kind, file, text);
  } catch {
    // the parse refuses it: each run is that refusal
  }
  const run = guarded(prepared ?? (() => t.parseTemplate(file, text, project)));
  const out = await run(); // the warm-up
  sized.push({ bytes: text.length, run, out, measures: [] });
}
// The sizes' measures interleave, so a burst of machine load lands on each size alike, never on one size's five alone.
for (let k = 0; k < 5; k++) for (const size of sized) size.measures.push(await measure(size.run));
for (const { bytes, out, measures } of sized) {
  runs.push({ bytes, ms: Math.min(...measures.map((m) => m.cpu)), wall: Math.min(...measures.map((m) => m.wall)), out });
}
share = await shareOf(sized[sized.length - 1].run);
console.log(JSON.stringify({ family, runs, share }));
