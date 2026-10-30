// The Tailwind check, judge side (Plan 4 Task 22): each class candidate's compiled declarations judged with Task 3's
// value rules, as the source stage judges a stylesheet, and reported on the class's file, line and column. Units:
// web:source:tailwind:<file> (one per file in scope with a class), or one web:source:tailwind `error` (the entry
// doesn't compile, tailwindcss is missing or outside its range) or `not-run` (no entry, or several).
import path from 'node:path';
import valueParser from 'postcss-value-parser';
import type { AdapterContext } from '../../../core/adapter.js';
import { readTextSafe } from '../../../core/safe-fs.js';
import type { CheckUnitResult, Finding } from '../../../core/types.js';
import { MARKUP_EXT, type WebProject } from '../project.js';
import type { WebOptions } from '../options.js';
import { groupsOf } from './constrained.js';
import { loadSyntax, markupLocals } from './feeds.js';
import { narrow, readTexts, runScope, summaryOf, type ParseCache, type RunScope, type SourceFiles } from './files.js';
import { COMPILE_TIMEOUT_SECONDS } from './preprocessor-compile.js';
import { syntaxKindOf } from './stylelint-config.js';
import { annotate, findSuppressions, suppressionsOf, type Suppression } from './suppressions.js';
import { applySitesOf, buildTailwindInChild, mergedFacts, NoUtilitiesError, type CompiledDecl, type TailwindBuild } from './tailwind-compile.js';
import type { TailwindEntry } from './tailwind-entry.js';
import { checkSites, type ClassSite } from './templates/index.js';
import { checkCustomProperty, checkDeclaration, type ValueScope, type Violation } from './value-check.js';

export const TAILWIND_RULE = 'web/tailwind-utility-value';

const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const extOf = (file: string) => path.posix.extname(file).toLowerCase();
const unit = (id: string, outcome: CheckUnitResult['outcome'], findings: Finding[] = [], detail?: string): CheckUnitResult => ({
  unit: id, scope: 'web', stage: 'source', outcome, findings, ...(detail === undefined ? {} : { detail }),
});
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export { findTailwindEntry, type TailwindEntry } from './tailwind-entry.js';

// ---- judging ----

/** Each `var(--tw-…)` name a value refers to. */
function slotRefs(value: string): string[] {
  const names: string[] = [];
  valueParser(value).walk((n) => {
    if (n.type === 'function' && n.value.toLowerCase() === 'var' && n.nodes[0]?.type === 'word' && n.nodes[0].value.startsWith('--tw-')) names.push(n.nodes[0].value);
  });
  return names;
}

/** `value` with the fallback of each `var(--tw-x, …)` whose slot `filled` holds dropped: the fallback never applies. */
function withoutDeadFallbacks(value: string, filled: ReadonlySet<string>): string {
  if (filled.size === 0 || !value.includes('--tw-')) return value;
  const parsed = valueParser(value);
  let changed = false;
  parsed.walk((n) => {
    if (n.type !== 'function' || n.value.toLowerCase() !== 'var') return;
    const name = n.nodes[0];
    if (name?.type === 'word' && filled.has(name.value) && n.nodes.length > 1) {
      n.nodes = [name];
      changed = true;
    }
  });
  return changed ? valueParser.stringify(parsed.nodes) : value;
}

const isConstrained = (property: string) => !property.startsWith('--') && groupsOf(property).length > 0;

// A raw part inside a larger value names the value as Tailwind emitted it (W1 guide replay: `rounded-full`'s
// `calc(infinity * 1px)` read as a bare "1px").
function messageOf(decl: CompiledDecl, v: Violation): string {
  const whole = decl.value.replace(/\s+/g, ' ').trim();
  if (v.kind !== 'raw-value' || v.text.replace(/\s+/g, ' ').trim() === whole) return v.message;
  return v.message.replace(`Raw value "${v.text}"`, `Raw value "${v.text}" (part of "${decl.value}")`);
}

function hintFor(token: string, decl: CompiledDecl, decls: readonly CompiledDecl[], v: Violation, prefix: string): string {
  const transition = /^transition(?:-timing-function|-duration)?$/.test(decl.property) && decls.some((d) => d.property === 'transition-property');
  if (transition) {
    return `; Tailwind's transition utilities fall back to a default easing and duration: declare motion.easing.standard in your tokens (izzy-ds maps it to Tailwind's default easing), or give the same element ease-<token> and duration-(--${prefix}-motion-duration-<name>) beside transition-[<property>]`;
  }
  const modifier = /\/([^/\]]+)$/.exec(token)?.[1];
  if (modifier !== undefined && v.text.toLowerCase().includes('color-mix(')) {
    return `; the /${modifier} opacity modifier mixes the colour in the browser: declare the translucent colour as its own token (an alpha token) and use that utility`;
  }
  return '';
}

// PR #14 row 4: a violation another check actually reported at the same site, for the same raw text: the arbitrary
// check's `web/tailwind-arbitrary-value` on the class (a template site) or on `@apply <class>` (stylelint's rule).
function reportedAt(site: ClassSite, v: Violation, reported: readonly Finding[]): boolean {
  return reported.some(
    (f) =>
      f.rule === 'web/tailwind-arbitrary-value' &&
      f.file === site.file &&
      f.line === site.line &&
      (f.snippet === site.token || f.snippet === `@apply ${site.token}`) &&
      f.message.includes(`"${v.text}"`),
  );
}

// The variants of a class (`md:hover:` of `md:hover:p-px`), split at top-level colons.
function variantsOf(token: string): string {
  let depth = 0;
  let cut = 0;
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (c === '[' || c === '(') depth++;
    else if (c === ']' || c === ')') depth--;
    else if (c === ':' && depth === 0) cut = i + 1;
  }
  return token.slice(0, cut);
}

/**
 * Judges each class site's compiled declarations: the scope's index and feeds (the run's, merged with the build's) and
 * the file's locals, plus the build's theme definitions and the class's own custom properties. A Tailwind slot
 * (`var(--tw-x)`) the class doesn't fill is another class's (judged there) or Tailwind's neutral initial value; its
 * fallback is judged, unless a sibling class (same attribute, element, helper call or `@apply`) fills the slot.
 */
export function judgeClasses(
  sites: readonly ClassSite[],
  build: TailwindBuild,
  scope: Pick<ValueScope, 'index' | 'feeds' | 'prefix'>,
  locals: ValueScope['locals'] = new Map(),
  reported: readonly Finding[] = [],
): Finding[] {
  const declsOf = (site: ClassSite): readonly CompiledDecl[] =>
    build.byClass.get(site.token) ?? build.inline.find((i) => i.site.group === site.group && i.site.token === site.token)?.decls ?? [];
  // PR #14 row 6: a slot a sibling fills makes a fallback dead only when both always apply together: the same group,
  // the same variant stack, and neither under a condition (`on && 'x'`, an object key, a cva/tv variant)
  const conditionsOf = (site: ClassSite) => `${site.group}\u0000${variantsOf(site.token)}`;
  const filledBy = new Map<string, Set<string>>();
  for (const site of sites) {
    if (site.conditional === true) continue;
    const set = filledBy.get(conditionsOf(site)) ?? new Set<string>();
    for (const d of declsOf(site)) if (d.property.startsWith('--tw-')) set.add(d.property);
    filledBy.set(conditionsOf(site), set);
  }
  const findings: Finding[] = [];
  for (const site of sites) {
    const decls = declsOf(site);
    if (decls.length === 0) continue;
    const own = new Map<string, string[]>();
    for (const d of decls) if (d.property.startsWith('--')) own.set(d.property, [...(own.get(d.property) ?? []), d.value]);
    const seen = new Set<string>();
    for (const decl of decls) {
      if (decl.written !== undefined) continue; // judged where it is written, by the source pass
      let violations: Violation[];
      if (decl.property.startsWith('--tw-')) {
        // a slot the rule also writes itself to a constrained property is judged there, once
        if (decls.some((o) => isConstrained(o.property) && o.value === decl.value)) continue;
        violations = checkCustomProperty(decl.property, decl.value, scope);
      } else {
        const value = site.conditional === true ? decl.value : withoutDeadFallbacks(decl.value, filledBy.get(conditionsOf(site)) ?? new Set());
        const scoped = new Map<string, string | readonly string[]>(locals);
        for (const [name, v] of build.theme) if (!scoped.has(name)) scoped.set(name, v);
        for (const [name, v] of own) scoped.set(name, v);
        // a slot is judged where it is filled (its definition, here or on a sibling), never at its use
        for (const name of slotRefs(value)) scoped.set(name, 'initial');
        violations = checkDeclaration(decl.property, value, { index: scope.index, prefix: scope.prefix, feeds: scope.feeds, locals: scoped });
      }
      for (const v of violations) {
        if (reportedAt(site, v, reported)) continue;
        const hint = hintFor(site.token, decl, decls, v, scope.prefix);
        const text = messageOf(decl, v);
        const message = `Tailwind class "${site.token}"${site.apply ? ' in @apply' : ''} (column ${site.column}) compiles to "${decl.property}: ${decl.value}": ${hint === '' ? text : text.replace(/\.$/, '')}${hint}`;
        if (seen.has(message)) continue;
        seen.add(message);
        findings.push({ rule: TAILWIND_RULE, scope: 'web', stage: 'source', message, file: site.file, line: site.line, symbol: site.symbol, snippet: site.token });
      }
    }
  }
  return findings;
}

// ---- units ----

/** The pieces of a source run the Tailwind units share with it (run-source.ts); computed here when absent. */
export interface TailwindRun {
  project: WebProject;
  files: SourceFiles; // the files in scope
  whole: SourceFiles; // the whole source set, the entry's closure included: the candidates come from it, whatever the scope
  scope: RunScope;
  texts: Map<string, string>;
  parses: ParseCache;
  entry: TailwindEntry; // runScope's
}

/** A run's Tailwind build, made before anything else is judged (its feeds reach every check: PR #14 row 5). */
export interface PreparedTailwind {
  final?: CheckUnitResult[]; // the run's only Tailwind units: a not-run or an error
  build?: TailwindBuild;
  sitesOf: Map<string, ClassSite[]>;
  markersOf: Map<string, Suppression[]>;
}

/**
 * Finds every class site of the whole source set (templates, scripts, `@apply` in stylesheets and markup) and builds
 * them in the compile child, under the run's deadline (`preprocessor.timeoutSeconds`) and its heap cap.
 */
export async function prepareTailwind(ctx: AdapterContext<WebOptions>, run: Omit<TailwindRun, 'files' | 'scope'>): Promise<PreparedTailwind> {
  const { project, whole, texts, parses, entry: choice } = run;
  const sitesOf = new Map<string, ClassSite[]>();
  const markersOf = new Map<string, Suppression[]>();
  if (choice === null) return { final: [], sitesOf, markersOf };
  if ('notRun' in choice) return { final: [unit('web:source:tailwind', 'not-run', [], choice.notRun)], sitesOf, markersOf };
  const add = (file: string, list: readonly ClassSite[]) => {
    if (list.length > 0) sitesOf.set(file, [...(sitesOf.get(file) ?? []), ...list]);
  };
  await readTexts(ctx.root, [...whole.css, ...whole.markup, ...whole.scripts], texts);
  for (const file of [...whole.markup, ...whole.scripts]) {
    const text = texts.get(file);
    if (text === undefined) continue;
    try {
      const summary = await summaryOf(parses, file, text, project);
      add(file, summary.classSites);
      markersOf.set(file, suppressionsOf(summary.markers.comments, summary.lines));
    } catch {
      // the template unit reports a file its parser can't read
    }
  }
  for (const file of [...whole.css, ...whole.markup]) {
    const text = texts.get(file);
    if (text === undefined || !/@apply\b/i.test(text)) continue;
    const kind = syntaxKindOf(file);
    if (kind === null) continue;
    try {
      add(file, applySitesOf(file, (await loadSyntax(project, kind)).parse(text, { from: path.join(ctx.root, file) }) as never));
      if (!markersOf.has(file)) markersOf.set(file, findSuppressions(text));
    } catch {
      // stylelint reports a stylesheet it can't parse
    }
  }
  const candidates = [...new Set([...sitesOf.values()].flat().map((s) => s.token))].sort(byCodePoint);
  const seconds = ctx.options.preprocessor?.timeoutSeconds ?? COMPILE_TIMEOUT_SECONDS;
  let build: TailwindBuild;
  try {
    build = await buildTailwindInChild(project, choice.entry, candidates, new Set(whole.css), seconds);
  } catch (err) {
    if (err instanceof NoUtilitiesError) return { final: [unit('web:source:tailwind', 'not-run', [], err.message)], sitesOf, markersOf };
    return { final: [unit('web:source:tailwind', 'error', [], errorText(err))], sitesOf, markersOf };
  }
  for (const i of build.inline) add(i.site.file, [i.site]);
  for (const i of build.inline) if (!markersOf.has(i.site.file) && texts.has(i.site.file)) markersOf.set(i.site.file, findSuppressions(texts.get(i.site.file)!));
  return { build, sitesOf, markersOf };
}

/**
 * The Tailwind units of a run: each file in scope with a class site gets `web:source:tailwind:<file>`. `scope` carries
 * the run's feeds, the build's merged in; `reported` is what the run's other checks reported, which a compiled
 * violation at the same site and text never repeats.
 */
export async function tailwindUnitsOf(
  ctx: AdapterContext<WebOptions>,
  prepared: PreparedTailwind,
  run: Pick<TailwindRun, 'project' | 'files' | 'scope' | 'texts' | 'parses'> & { reported: readonly Finding[] },
): Promise<CheckUnitResult[]> {
  if (prepared.final !== undefined) return prepared.final;
  const build = prepared.build!;
  const { project, files, scope, texts, parses, reported } = run;
  const inScope = new Set([...files.css, ...files.markup, ...files.scripts]);
  const units: CheckUnitResult[] = [];
  for (const [file, list] of [...prepared.sitesOf].sort((a, b) => byCodePoint(a[0], b[0]))) {
    if (!inScope.has(file)) continue;
    const id = `web:source:tailwind:${file}`;
    const unknown = list.find((s) => s.apply === true && !build.byClass.has(s.token));
    if (unknown !== undefined) {
      units.push(unit(id, 'error', [], `Tailwind class "${unknown.token}" in @apply (line ${unknown.line}) has no rule in ${build.entry}'s build, so izzy-ds can't judge it`));
      continue;
    }
    let locals = new Map<string, string[]>();
    try {
      if (MARKUP_EXT.has(extOf(file))) locals = await markupLocals((await summaryOf(parses, file, texts.get(file) ?? (await readTextSafe(ctx.root, file)), project)).styleBlocks, project);
    } catch {
      // as the template unit: no locals
    }
    const findings = judgeClasses(list, build, { index: scope.index, prefix: scope.prefix, feeds: scope.feeds }, locals, reported);
    const annotated = annotate(findings, new Map([[file, prepared.markersOf.get(file) ?? []]]));
    units.push(unit(id, annotated.length > 0 ? 'fail' : 'pass', annotated));
  }
  return units;
}

/**
 * The Tailwind units on their own (tests, and a caller without a source run): the run's scope and entry, the build,
 * and the arbitrary check's template findings as what is already reported.
 */
export async function tailwindUnits(ctx: AdapterContext<WebOptions>): Promise<CheckUnitResult[]> {
  const texts = new Map<string, string>();
  const parses: ParseCache = new Map();
  const r = await runScope(ctx, texts, parses);
  const files = narrow(r.whole, ctx.scope);
  const prepared = await prepareTailwind(ctx, { project: r.project, whole: r.whole, texts, parses, entry: r.tailwindEntry });
  if (prepared.final !== undefined) return prepared.final;
  const facts = mergedFacts(prepared.build!, r.scope);
  const reported: Finding[] = [];
  for (const file of [...files.markup, ...files.scripts]) {
    const text = texts.get(file);
    if (text === undefined) continue;
    try {
      reported.push(...checkSites((await summaryOf(parses, file, text, r.project)).sites, { ...r.scope, feeds: facts.feeds }));
    } catch {
      // the template unit reports it
    }
  }
  return tailwindUnitsOf(ctx, prepared, { project: r.project, files, scope: { ...r.scope, ...facts }, texts, parses, reported });
}
