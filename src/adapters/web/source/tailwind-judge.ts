// The Tailwind check, judge side (Plan 4 Task 22): each class candidate's compiled declarations judged with Task 3's
// value rules and the motion rules (unslop plan Task 4), as the source stage judges a stylesheet, and reported on the
// class's file, line and column. Units: web:source:tailwind:<file> (one per file in scope with a class), or one
// web:source:tailwind `error` (the entry doesn't compile, tailwindcss is missing or outside its range) or `not-run` (no
// entry, or several).
import path from 'node:path';
import valueParser from 'postcss-value-parser';
import type { AdapterContext } from '../../../core/adapter.js';
import { readTextSafe } from '../../../core/safe-fs.js';
import type { CheckUnitResult, Finding } from '../../../core/types.js';
import { MARKUP_EXT, type WebProject } from '../project.js';
import type { WebOptions } from '../options.js';
import { groupsOf } from './constrained.js';
import { cssIdentName, cssValueText } from './css-ident.js';
import { loadSyntax, markupLocals } from './feeds.js';
import { generatedOf, narrow, readTexts, resolvedAdditions, runScope, summaryOf, withResolvedStylesheets, type ParseCache, type RunScope, type SourceFiles } from './files.js';
import { COMPILE_TIMEOUT_SECONDS } from './preprocessor-compile.js';
import { syntaxKindOf } from './stylelint-config.js';
import { annotate, findSuppressions, suppressionsOf, type Suppression } from './suppressions.js';
import { applySitesOf, mergedFacts, NoUtilitiesError, tailwindSession, type CompiledDecl, type OffScale, type TailwindBuild, type UnscannedDecl } from './tailwind-compile.js';
import type { TailwindEntry } from './tailwind-entry.js';
import { checkSites, type ClassSite } from './templates/index.js';
import { readTailwindMap, webDistDir } from '../tokens/output.js';
import postcss, { type Declaration } from 'postcss';
import { checkCustomProperty, checkDeclaration, type ValueScope, type Violation } from './value-check.js';
import { withHint } from '../../../check/hints.js';
import { checkMotionBlock, enclosingOf, hoverContext, stylesheetMotion, variantName, type EnclosingNode, type MotionRule } from './motion-check.js';

export const TAILWIND_RULE = 'web/tailwind-utility-value';
export const OFF_SCALE_RULE = 'web/tailwind-off-scale';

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
    return `Tailwind's transition utilities fall back to a default easing and duration: declare motion.easing.standard in your tokens (izzy-ds maps it to Tailwind's default easing), or give the same element ease-<token> and duration-(--${prefix}-motion-duration-<name>) beside transition-[<property>]`;
  }
  const modifier = /\/([^/\]]+)$/.exec(token)?.[1];
  if (modifier !== undefined && v.text.toLowerCase().includes('color-mix(')) {
    return `the /${modifier} opacity modifier mixes the colour in the browser: declare the translucent colour as its own token (an alpha token) and use that utility`;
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

/**
 * The motion rules a class site's compiled declarations break (unslop plan Task 4), at most one finding per motion rule:
 * `--tw-scale-x`, `--tw-scale-y` and `--tw-scale-z` each break web/hover-scale with a message of their own. Each compiled
 * rule's declarations are one block (PR #16 row 5), under its compiled selectors and at-rules (a variant's `:hover`), and
 * for an `@apply` under the at-rule's own enclosing rules too. A declaration an `@utility` writes (`origin`) is judged at
 * the class only for what the class adds: a violation the source pass reports on that very declaration where it is
 * written is the definition's, reported there whatever the scope, never at the class (PR #16 rows 4 and 6), while
 * `hover:lift` of `@utility lift { scale: 1.05 }` fails at the class, whose variant adds the hover.
 */
function motionFindings(site: ClassSite, decls: readonly CompiledDecl[], hoverVariants: ReadonlySet<string>): Finding[] {
  const blocks = new Map<string, CompiledDecl[]>();
  for (const decl of decls) {
    const key = decl.chain.join('\u0000');
    blocks.set(key, [...(blocks.get(key) ?? []), decl]);
  }
  const found = new Set<MotionRule>();
  const out: Finding[] = [];
  for (const block of blocks.values()) {
    const chain = [...(site.enclosing?.chain ?? []), ...block[0]!.chain];
    const context = { hover: hoverContext(chain, hoverVariants), keyframes: site.enclosing?.keyframes ?? false };
    for (const v of checkMotionBlock(block.map((d) => ({ property: d.property, value: d.value, important: d.important })), context)) {
      if (found.has(v.rule) || block[v.at]!.origin?.motion.includes(v.rule) === true) continue;
      found.add(v.rule);
      const decl = block[v.quoted]!;
      out.push({
        rule: v.rule,
        scope: 'web',
        stage: 'source',
        message: `Tailwind class "${site.token}"${site.apply ? ' in @apply' : ''} (column ${site.column}) compiles to "${decl.property}: ${decl.value}": ${v.message}`,
        file: site.file,
        line: site.line,
        symbol: site.symbol,
        snippet: site.token,
      });
    }
  }
  return out;
}

/**
 * The motion findings in the repo stylesheets the entry loads (StylesheetMotion), by file: the source pass's verdict on
 * a stylesheet the run doesn't scan, with judgeUnscanned's note, and what Tailwind's build adds, with where it puts it.
 */
function stylesheetFindings(build: TailwindBuild): Map<string, Finding[]> {
  const out = new Map<string, Finding[]>();
  for (const m of build.motion) {
    const hint = m.kind === 'definition' ? unscannedHint(m.file, build) : `Tailwind's build puts it under "${m.context ?? ''}"`;
    const finding: Finding = { rule: m.rule, scope: 'web', stage: 'source', message: withHint(m.message, hint), file: m.file, line: m.line, symbol: m.symbol, snippet: m.snippet };
    out.set(m.file, [...(out.get(m.file) ?? []), finding]);
  }
  return out;
}
const unscannedHint = (file: string, build: TailwindBuild) => `${file} is part of ${build.entry}'s Tailwind build and isn't one of the stylesheets izzy-ds lints, so the Tailwind check judges it`;

// A compiled declaration's conditions (PR #14 re-review 2): every enclosing at-rule (`@media …`, `@supports …`) and
// selector, its own class written `&`, so a sibling's `.ease-x` and the consumer's `.transition` read alike and a
// condition the utility adds itself (`@utility x { @media … { --tw-ease: … } }`, `&:hover`) stays one.
const SELECTOR_CLASS = /\.((?:\\[0-9a-fA-F]{1,6}\s?|\\[^\n\r\f0-9a-fA-F]|[\w-]|[^\x00-\x7f])+)/g;
function compiledConditions(decl: CompiledDecl, token: string): string[] {
  return decl.chain.map((part) => (part.startsWith('@') ? part : part.replace(SELECTOR_CLASS, (m, name: string) => (cssIdentName(name) === token ? '&' : m))));
}
// Whether a replacement applies wherever the consumer does: each of its conditions is one of the consumer's.
function coveredBy(replacement: readonly string[], consumer: readonly string[]): boolean {
  const left = [...consumer];
  for (const c of replacement) {
    const at = left.indexOf(c);
    if (at === -1) return false;
    left.splice(at, 1);
  }
  return true;
}

const RESETS = new Set(['initial', 'inherit', 'unset', 'revert', 'revert-layer']);
/**
 * Whether an assignment's value is a real one (round 3 row 4): not empty, not a CSS-wide reset, and each var() in it a
 * registry name, a theme definition that is itself proven (a cycle never is), or one with a proven fallback.
 */
function provenValue(value: string, index: ReadonlyMap<string, unknown>, theme: ReadonlyMap<string, string>, seen: ReadonlySet<string> = new Set()): boolean {
  // round 4 row 4: read as the browser reads it first (`\69nitial` is `initial`, `v\61r(` is `var(`)
  const text = cssValueText(value).text.trim();
  if (text === '' || RESETS.has(cssIdentName(text).toLowerCase())) return false;
  let ok = true;
  valueParser(text).walk((n) => {
    if (n.type === 'word' && RESETS.has(cssIdentName(n.value).toLowerCase())) ok = false; // a reset anywhere in it: unproven
    if (!ok || n.type !== 'function' || n.value.toLowerCase() !== 'var') return;
    const name = n.nodes[0]?.type === 'word' ? cssIdentName(n.nodes[0].value) : '';
    const comma = n.nodes.findIndex((x) => x.type === 'div' && x.value === ',');
    const fallback = comma === -1 ? null : valueParser.stringify(n.nodes.slice(comma + 1));
    const resolved = index.has(name) || (theme.has(name) && !seen.has(name) && provenValue(theme.get(name)!, index, theme, new Set([...seen, name])));
    if (!resolved && !(fallback !== null && provenValue(fallback, index, theme, seen))) ok = false;
    return false; // its fallback was judged above
  });
  return ok;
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
  // each slot an unconditional sibling assigns, with the compiled conditions of each assignment (re-review 2)
  const filledBy = new Map<string, Map<string, string[][]>>();
  for (const site of sites) {
    if (site.conditional === true) continue;
    const slots = filledBy.get(conditionsOf(site)) ?? new Map<string, string[][]>();
    for (const d of declsOf(site)) {
      // round 3 row 4: only a proven value replaces (never `initial` and the other resets, an empty value or an
      // unresolved var())
      if (d.property.startsWith('--tw-') && provenValue(d.value, scope.index, build.theme)) slots.set(d.property, [...(slots.get(d.property) ?? []), compiledConditions(d, site.token)]);
    }
    filledBy.set(conditionsOf(site), slots);
  }
  // the slots a replacement fills wherever `decl` applies: an assignment whose compiled conditions are all the consumer's
  const filledFor = (site: ClassSite, decl: CompiledDecl): Set<string> => {
    const mine = compiledConditions(decl, site.token);
    const out = new Set<string>();
    for (const [slot, assignments] of filledBy.get(conditionsOf(site)) ?? []) {
      if (assignments.some((a) => coveredBy(a, mine))) out.add(slot);
    }
    return out;
  };
  const findings: Finding[] = [];
  const hoverVariants = new Set(build.hoverVariants);
  for (const site of sites) {
    const decls = declsOf(site);
    if (decls.length === 0) continue; // an off-scale class builds nothing here: its one finding is web/tailwind-off-scale
    findings.push(...motionFindings(site, decls, hoverVariants));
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
        const value = site.conditional === true ? decl.value : withoutDeadFallbacks(decl.value, filledFor(site, decl));
        const scoped = new Map<string, string | readonly string[]>(locals);
        for (const [name, v] of build.theme) if (!scoped.has(name)) scoped.set(name, v);
        for (const [name, v] of own) scoped.set(name, v);
        // a slot is judged where it is filled (its definition, here or on a sibling), never at its use
        for (const name of slotRefs(value)) scoped.set(name, 'initial');
        violations = checkDeclaration(decl.property, value, { index: scope.index, prefix: scope.prefix, feeds: scope.feeds, locals: scoped });
      }
      for (const v of violations) {
        if (reportedAt(site, v, reported)) continue;
        const message = withHint(
          `Tailwind class "${site.token}"${site.apply ? ' in @apply' : ''} (column ${site.column}) compiles to "${decl.property}: ${decl.value}": ${messageOf(decl, v)}`,
          hintFor(site.token, decl, decls, v, scope.prefix),
        );
        if (seen.has(message)) continue;
        seen.add(message);
        findings.push({ rule: TAILWIND_RULE, scope: 'web', stage: 'source', message, file: site.file, line: site.line, symbol: site.symbol, snippet: site.token });
      }
    }
  }
  return findings;
}

// ---- Tailwind's default scale ----

// A length in px (rem and em at 16px) or a plain number, from a value written as one or as `calc(<a> * <b>)`.
function measure(value: string): { n: number; unit: 'px' | '' } | null {
  const text = value.replace(/\s+/g, ' ').trim();
  const m = /^(-?(?:\d+\.?\d*|\.\d+))(px|rem|em)?$/i.exec(text);
  if (m !== null) return { n: Number(m[1]) * (m[2] !== undefined && m[2].toLowerCase() !== 'px' ? 16 : 1), unit: m[2] === undefined ? '' : 'px' };
  const c = /^calc\((.+?)\s*\*\s*(.+)\)$/i.exec(text);
  if (c === null) return null;
  const a = measure(c[1]!);
  const b = measure(c[2]!);
  if (a === null || b === null || (a.unit !== '' && b.unit !== '')) return null;
  return { n: a.n * b.n, unit: a.unit || b.unit };
}

/**
 * The finding for a class that only Tailwind's default theme builds: its kit token utilities, nearest value first (code
 * point order where the values can't be compared), up to five.
 */
// A colour utility's role, in the segments Plan 1's standard names use for it (src/core/standard-tokens.ts:
// color.surface.*, color.text.*, color.border.*, color.focus.ring). W1 guide replay N3: `bg-zinc-50` was offered text and
// component colours.
const ROLES: Record<string, readonly string[]> = {
  bg: ['surface'], text: ['text'], border: ['border', 'focus'], outline: ['border', 'focus'], ring: ['border', 'focus'], divide: ['border'],
};

/** What the off-scale suggestions know of the kit's theme variables: each one's token value and token name. */
export interface KitTokens {
  value: (themeVar: string) => string | undefined;
  name: (themeVar: string) => string | undefined;
}

function offScaleFinding(site: ClassSite, off: OffScale, kit: KitTokens): Finding {
  // a negative utility (`-m-4`, -16px) is ranked by its size against the tokens' values (PR #15 Codex review), and its
  // suggestions keep the sign
  const measured = measure(off.value);
  const target = measured !== null && off.negative ? { ...measured, n: Math.abs(measured.n) } : measured;
  const distance = (themeVar: string) => {
    const v = kit.value(themeVar);
    const m = v === undefined ? null : measure(v);
    return target === null || m === null || m.unit !== target.unit ? Number.POSITIVE_INFINITY : Math.abs(m.n - target.n);
  };
  // a colour suggestion of the utility's role first, and only those when there is one; then nearest value
  const roles = groupsOf(off.property).includes('color') ? (ROLES[off.root] ?? []) : [];
  const inRole = (themeVar: string) => roles.some((r) => (kit.name(themeVar) ?? '').split('.').includes(r));
  const pool = roles.length > 0 && off.suggestions.some((s) => inRole(s.themeVar)) ? off.suggestions.filter((s) => inRole(s.themeVar)) : off.suggestions;
  const ranked = pool
    .map((s) => ({ ...s, d: distance(s.themeVar) }))
    .sort((a, b) => a.d - b.d || byCodePoint(a.utility, b.utility))
    .slice(0, 5)
    .map((s) => s.utility);
  const advice = ranked.length > 0
    ? `use ${ranked.join(', ')}`
    : `no token utility of the registry fits ${off.root}-*: add a ${off.property} token, or use an arbitrary value with a registry variable`;
  // the suggestion is the finding's hint, appended the one shared way (src/check/hints.ts)
  const message = withHint(`"${site.token}" is Tailwind's default scale, not a design token`, `${advice} (at column ${site.column})`);
  return { rule: OFF_SCALE_RULE, scope: 'web', stage: 'source', message, file: site.file, line: site.line, symbol: site.symbol, snippet: site.token };
}

/** Each registry custom property's value in the default permutation (the first `:root` block of tokens.css). */
async function defaultTokenValues(ctx: AdapterContext<WebOptions>): Promise<Map<string, string>> {
  const values = new Map<string, string>();
  try {
    const css = await readTextSafe(ctx.root, `${webDistDir(ctx.config)}/tokens.css`);
    const root = postcss.parse(css, { map: false });
    const first = root.nodes.find((n): n is postcss.Rule => n.type === 'rule' && n.selector.trim() === ':root');
    first?.walkDecls((d) => {
      if (d.prop.startsWith('--')) values.set(d.prop, d.value);
    });
  } catch {
    // no tokens.css: the suggestions keep code-point order
  }
  return values;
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
  added: string[]; // the stylesheets the loader resolved that the source set lacked: the run adds them (re-review 1)
  sitesOf: Map<string, ClassSite[]>;
  markersOf: Map<string, Suppression[]>;
  kit?: KitTokens; // the kit's theme variables' tokens (off-scale suggestions)
  variantMotion?: Map<string, Finding[]>; // custom hover variants in the scanned stylesheets (variantFindings), by file
}

/**
 * Finds every class site of the whole source set (templates, scripts, `@apply` in stylesheets and markup) and builds
 * them in the compile child, under the run's deadline (`preprocessor.timeoutSeconds`) and its heap cap.
 */
export async function prepareTailwind(ctx: AdapterContext<WebOptions>, run: Omit<TailwindRun, 'files' | 'scope'>): Promise<PreparedTailwind> {
  const { project, whole, texts, parses, entry: choice } = run;
  const sitesOf = new Map<string, ClassSite[]>();
  const markersOf = new Map<string, Suppression[]>();
  if (choice === null) return { final: [], sitesOf, markersOf, added: [] };
  if ('notRun' in choice) return { final: [unit('web:source:tailwind', 'not-run', [], choice.notRun)], sitesOf, markersOf, added: [] };
  const seconds = ctx.options.preprocessor?.timeoutSeconds ?? COMPILE_TIMEOUT_SECONDS;
  const session = tailwindSession(project, seconds);
  try {
    // round 4 row 5, fixes 5 row 2: the kit's own CSS output from the config's generators, for both roles (never
    // registry.json); in each the Tailwind check exempts only the registry tokens' own custom properties, whether the
    // source scan skips the file whole (a home's) or checks it (a consumer's mounted copy, round 5 row 1)
    const generated = await generatedOf(ctx);
    // re-review 1: the files the loader actually resolves are scanned first, whatever import reached them
    const added = resolvedAdditions(generated, whole, await session.resolve(choice.entry));
    const scanned = { ...whole, css: [...whole.css, ...added] };
    const outputs = new Set([...generated.files, ...generated.tokenDefinitions]);
    // only a custom property is ever a token definition, whatever a registry alias says (round 6 row 1)
    const registryNames = new Set(ctx.registry.tokens.flatMap((t) => [t.names.web, ...t.aliases]).filter((n) => n.startsWith('--')));
    // the kit's Tailwind theme variables: the default scale is checked against them, a token's value orders them
    const { themeVars, kit } = await kitThemeOf(ctx);
    return {
      ...(await prepareSites(ctx, run, scanned, sitesOf, markersOf, (candidates) => session.build(choice.entry, candidates, new Set(scanned.css), { outputs, registryNames, themeVars }))),
      added,
      kit,
    };
  } catch (err) {
    if (err instanceof NoUtilitiesError) return { final: [unit('web:source:tailwind', 'not-run', [], err.message)], sitesOf, markersOf, added: [] };
    return { final: [unit('web:source:tailwind', 'error', [], errorText(err))], sitesOf, markersOf, added: [] };
  } finally {
    await session.close();
  }
}

async function prepareSites(
  ctx: AdapterContext<WebOptions>,
  run: Omit<TailwindRun, 'files' | 'scope'>,
  whole: SourceFiles,
  sitesOf: Map<string, ClassSite[]>,
  markersOf: Map<string, Suppression[]>,
  build: (candidates: string[]) => Promise<TailwindBuild>,
): Promise<Omit<PreparedTailwind, 'added'>> {
  const { project, texts, parses } = run;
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
  const built = await build(candidates);
  for (const i of built.inline) add(i.site.file, [i.site]);
  for (const i of built.inline) if (!markersOf.has(i.site.file) && texts.has(i.site.file)) markersOf.set(i.site.file, findSuppressions(texts.get(i.site.file)!));
  const variantMotion = new Map<string, Finding[]>();
  const hoverVariants = new Set(built.hoverVariants);
  for (const file of hoverVariants.size === 0 ? [] : [...whole.css, ...whole.markup]) {
    const text = texts.get(file);
    const kind = syntaxKindOf(file);
    if (text === undefined || kind === null || !/@variant\b/i.test(text)) continue;
    try {
      const found = variantFindings(file, (await loadSyntax(project, kind)).parse(text, { from: path.join(ctx.root, file) }) as never, hoverVariants, built.entry);
      if (found.length > 0) variantMotion.set(file, found);
      if (!markersOf.has(file)) markersOf.set(file, findSuppressions(text));
    } catch {
      // stylelint reports a stylesheet it can't parse
    }
  }
  return { build: built, sitesOf, markersOf, variantMotion };
}

/**
 * What a scanned stylesheet (or a markup file's `<style>`) breaks once the project's custom variants that compile to
 * `:hover` are read as hover (PR #16 round 2, rows 3 and 9): the source pass's motion verdict with them, less what the
 * source pass (stylelint) reports without them, declaration by declaration. So a declaration under `@variant pointer`
 * fails in a CSS module, a Vue `<style>` or the entry itself, once, wherever Tailwind compiles it.
 */
function variantFindings(file: string, parsed: { walkDecls(cb: (d: Declaration) => void): void }, hoverVariants: ReadonlySet<string>, entry: string): Finding[] {
  const decls: Declaration[] = [];
  parsed.walkDecls((d) => void decls.push(d));
  const plain = new Set(stylesheetMotion(decls).map(({ decl, violation }) => `${decls.indexOf(decl)}\u0000${violation.rule}`));
  return stylesheetMotion(decls, hoverVariants)
    .filter(({ decl, violation }) => !plain.has(`${decls.indexOf(decl)}\u0000${violation.rule}`))
    .map(({ decl, quoted, violation }) => {
      const chain = enclosingOf(decl as { parent?: EnclosingNode }).chain;
      const names = chain.map(variantName).filter((n): n is string => n !== null && hoverVariants.has(n));
      return {
        rule: violation.rule,
        scope: 'web' as const,
        stage: 'source' as const,
        message: withHint(violation.message, `${names.map((n) => `@variant ${n}`).join(', ')} compiles to :hover in ${entry}`),
        file,
        line: decl.source?.start?.line ?? 1,
        symbol: chain.join(' » ') || '(root)',
        snippet: `${quoted.prop}: ${quoted.value}`,
      };
    });
}

/**
 * The kit's Tailwind theme variables (themes.json), which the default-scale check builds its suggestions from, and each
 * one's token: its name (a colour's role) and its value in the default permutation (the order).
 */
async function kitThemeOf(ctx: AdapterContext<WebOptions>): Promise<{ themeVars: string[]; kit: KitTokens }> {
  const kitMap = await readTailwindMap(ctx.root, ctx.config);
  const byToken = new Map(ctx.registry.tokens.map((t) => [t.name, t.names.web]));
  const values = await defaultTokenValues(ctx);
  const kit: KitTokens = {
    name: (themeVar) => kitMap[themeVar],
    value: (themeVar) => {
      const token = kitMap[themeVar];
      const web = token === undefined ? undefined : byToken.get(token);
      return web === undefined ? undefined : values.get(web);
    },
  };
  return { themeVars: Object.keys(kitMap), kit };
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
  // the motion findings in the stylesheets Tailwind loads, each file's joined to that file's unit (made for them when
  // it has none), whenever the file is in the run's scope
  const sheetMotion = stylesheetFindings(build);
  for (const [file, found] of prepared.variantMotion ?? []) sheetMotion.set(file, [...(sheetMotion.get(file) ?? []), ...found]);
  const takeMotion = (file: string): Finding[] => {
    const found = sheetMotion.get(file) ?? [];
    sheetMotion.delete(file);
    return ctx.scope.all || ctx.scope.files.includes(file) ? found : [];
  };
  for (const [file, list] of [...prepared.sitesOf].sort((a, b) => byCodePoint(a[0], b[0]))) {
    if (!inScope.has(file)) continue;
    const id = `web:source:tailwind:${file}`;
    const unknown = list.find((s) => s.apply === true && !build.byClass.has(s.token) && !build.offScale.has(s.token));
    if (unknown !== undefined) {
      takeMotion(file); // the file's one unit is this error
      units.push(unit(id, 'error', [], `Tailwind class "${unknown.token}" in @apply (line ${unknown.line}) has no rule in ${build.entry}'s build, so izzy-ds can't judge it`));
      continue;
    }
    let locals = new Map<string, string[]>();
    try {
      if (MARKUP_EXT.has(extOf(file))) locals = await markupLocals((await summaryOf(parses, file, texts.get(file) ?? (await readTextSafe(ctx.root, file)), project)).styleBlocks, project);
    } catch {
      // as the template unit: no locals
    }
    const findings = [
      ...judgeClasses(list, build, { index: scope.index, prefix: scope.prefix, feeds: scope.feeds }, locals, reported),
      ...list.flatMap((site) => {
        const off = build.offScale.get(site.token);
        return off === undefined ? [] : [offScaleFinding(site, off, prepared.kit ?? { value: () => undefined, name: () => undefined })];
      }),
      ...takeMotion(file),
    ].sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
    const annotated = annotate(findings, new Map([[file, prepared.markersOf.get(file) ?? []]]));
    units.push(unit(id, annotated.length > 0 ? 'fail' : 'pass', annotated));
  }
  // round 3 row 3: a loaded repo stylesheet the run doesn't scan (not CSS by name, a generated glob the kit didn't
  // write) is judged here, at its own lines
  const byFile = new Map<string, UnscannedDecl[]>();
  for (const d of build.unscanned) byFile.set(d.file, [...(byFile.get(d.file) ?? []), d]);
  for (const file of sheetMotion.keys()) if (!byFile.has(file)) byFile.set(file, []);
  for (const [file, decls] of [...byFile].sort((a, b) => byCodePoint(a[0], b[0]))) {
    if (!ctx.scope.all && !ctx.scope.files.includes(file)) continue;
    const findings = [...judgeUnscanned(decls, build, { index: scope.index, prefix: scope.prefix, feeds: scope.feeds }), ...takeMotion(file)].sort(
      (a, b) => (a.line ?? 0) - (b.line ?? 0),
    );
    let markers: Suppression[] = [];
    try {
      markers = findSuppressions(texts.get(file) ?? (await readTextSafe(ctx.root, file)));
    } catch {
      // unreadable now: no markers
    }
    const annotated = annotate(findings, new Map([[file, markers]]));
    units.push(unit(`web:source:tailwind:${file}`, annotated.length > 0 ? 'fail' : 'pass', annotated));
  }
  return units;
}

const UNSCANNED_RULE: Partial<Record<Violation['kind'], string>> = {
  'raw-custom-property': 'web/no-raw-custom-property',
  'token-redeclared': 'web/registry-redeclared',
};

/** The declarations of loaded stylesheets the run doesn't scan, judged as the source pass judges a stylesheet's. */
function judgeUnscanned(decls: readonly UnscannedDecl[], build: TailwindBuild, scope: Pick<ValueScope, 'index' | 'feeds' | 'prefix'>): Finding[] {
  const findings: Finding[] = [];
  const locals = new Map<string, string | readonly string[]>(build.theme);
  for (const d of decls) if (d.property.startsWith('--')) locals.set(d.property, [...[locals.get(d.property) ?? []].flat(), d.value]);
  for (const d of decls) {
    for (const v of checkDeclaration(d.property, d.value, { index: scope.index, prefix: scope.prefix, feeds: scope.feeds, locals })) {
      findings.push({
        rule: UNSCANNED_RULE[v.kind] ?? 'web/registry-only',
        scope: 'web',
        stage: 'source',
        message: withHint(v.message, unscannedHint(d.file, build)),
        file: d.file,
        line: d.line,
        symbol: d.selector === '' ? '(root)' : d.selector,
        snippet: `${d.property}: ${d.value}`,
      });
    }
  }
  return findings;
}

/**
 * The Tailwind units on their own (tests, and a caller without a source run): the run's scope and entry, the build,
 * and the arbitrary check's template findings as what is already reported.
 */
export async function tailwindUnits(ctx: AdapterContext<WebOptions>): Promise<CheckUnitResult[]> {
  const texts = new Map<string, string>();
  const parses: ParseCache = new Map();
  const first = await runScope(ctx, texts, parses);
  const prepared = await prepareTailwind(ctx, { project: first.project, whole: first.whole, texts, parses, entry: first.tailwindEntry });
  if (prepared.final !== undefined) return prepared.final;
  const r = { ...first, ...(await withResolvedStylesheets(ctx, { ...first, texts, parses }, prepared.added)) };
  const files = narrow(r.whole, ctx.scope);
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
