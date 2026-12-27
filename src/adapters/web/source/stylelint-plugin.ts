// The izzy-ds stylelint rules (Plan 4 Task 3; the preprocessor-variable rule from the Task 4 review; @property and
// @apply from the PR #13 review; the motion rules from the unslop plan's Task 3). Built to dist/web/stylelint-plugin.js,
// because stylelint loads plugins with native import(); see pluginPath().
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { ChildNode, Declaration, Root } from 'postcss';
import stylelint from 'stylelint';
import { repoPaths } from '../../../core/glob.js';
import { indexRegistry, type Registry, type RegistryToken } from '../../../core/registry.js';
import {
  addFeed,
  addStyleFacts,
  applyDeclarations,
  bodyFeeds,
  callOf,
  definitionOf,
  emptyFacts,
  initialValueOf,
  localVariablesOf,
  parameterDefaultsOf,
  propagateFeeds,
  registeredName,
  type PreprocessorNode,
  type StyleFacts,
} from './preprocessor.js';
import { cssIdentName } from './css-ident.js';
import { stylesheetMotion, type MotionRule } from './motion-check.js';
import { classLabel, motionFailure, RULES, UNSUPPORTED_BLOCK, unsupportedBlockMessage } from './stylelint-rules.js';
import {
  checkArguments, checkCustomProperty, checkPreprocessorVariable, checkUse, type FeedKey, type ValueScope, type Violation,
} from './value-check.js';

export { pluginPath, RULES } from './stylelint-rules.js';

const { createPlugin, utils: { report, ruleMessages, validateOptions } } = stylelint;

export interface PluginOptions {
  registry?: Registry;
  registryPath?: string; // editor use: read with readFileSync, relative to process.cwd()
  tailwind?: Record<string, string>; // Tailwind theme variable -> registry token name
  // custom properties and preprocessor variables (`$x`, `@x`) used in constrained properties in the run -> what each
  // feeds (value-check's FeedKey: a group, `<group>:math`, `unknown`)
  feeds?: Record<string, string[]>;
  variables?: Record<string, string[]>; // preprocessor variable definitions seen across the run: bare name -> values
  functions?: string[]; // SCSS functions the run defines; the file's own are added
  unknownVariables?: 'report' | 'skip'; // 'skip' in an editor, where `variables` holds only the open file's definitions
  generated?: string[]; // globs, relative to `root`: generated files are exempt
  root?: string; // the directory `generated` is relative to (the repo root); default process.cwd()
  run?: object; // the izzy-ds run the lint is part of (AdapterContext.run): what it asks of the file system is asked once
}

// An option set to undefined counts as absent.
const isObject = (v: unknown) => v === undefined || (typeof v === 'object' && v !== null && !Array.isArray(v));
const isString = (v: unknown) => v === undefined || typeof v === 'string';
const POSSIBLE_OPTIONS = {
  registry: [isObject],
  registryPath: [isString],
  tailwind: [isObject],
  feeds: [isObject],
  generated: [isString],
  root: [isString],
  run: [isObject],
  variables: [isObject],
  functions: [isString],
  unknownVariables: ['report', 'skip'],
};

const fileRegistries = new Map<string, { mtimeMs: number; registry: Registry }>();
function readRegistryFile(registryPath: string): Registry {
  const abs = path.resolve(process.cwd(), registryPath);
  const { mtimeMs } = statSync(abs);
  const hit = fileRegistries.get(abs);
  if (hit && hit.mtimeMs === mtimeMs) return hit.registry;
  const json = JSON.parse(readFileSync(abs, 'utf8')) as Registry;
  if (!json || !Array.isArray(json.tokens)) throw new Error(`${registryPath} is not a registry (no tokens array)`);
  fileRegistries.set(abs, { mtimeMs, registry: json });
  return json;
}

const indexes = new WeakMap<Registry, Map<string, RegistryToken>>();
function indexOf(registry: Registry, tailwind: Record<string, string> | undefined): Map<string, RegistryToken> {
  let base = indexes.get(registry);
  if (!base) indexes.set(registry, (base = indexRegistry(registry)));
  if (!tailwind || Object.keys(tailwind).length === 0) return base;
  const index = new Map(base);
  const byName = new Map(registry.tokens.map((t) => [t.name, t]));
  for (const [themeVar, tokenName] of Object.entries(tailwind)) {
    const token = byName.get(tokenName);
    if (token) index.set(themeVar.startsWith('--') ? themeVar : `--${themeVar}`, token);
  }
  return index;
}

// What the file system says of an accented name is kept for the izzy-ds run the lint is part of; by itself, Stylelint gives each
// sheet one result, for all its rules.
function isGenerated(root: Root, { generated, root: base, run }: PluginOptions, result: stylelint.PostcssResult): boolean {
  const file = root.source?.input.file;
  if (!file || !generated || generated.length === 0) return false;
  const dir = path.resolve(base ?? process.cwd());
  return repoPaths(dir, run ?? result).leavesOut(path.relative(dir, file).split(path.sep).join('/'), generated);
}

// A declaration's property as the browser reads it (`--a\62` is `--ab`, `\2d\2d x` is `--x`): every rule compares this.
const propOf = (d: { prop: string }) => cssIdentName(d.prop);

// Every definition of each custom property (declarations, `@property` initial values, `@apply [--x:v]`): a use is
// accepted when any one of them is.
function fileLocals(root: Root): Map<string, string[]> {
  const locals = new Map<string, string[]>();
  const add = (name: string, value: string) => locals.set(name, [...(locals.get(name) ?? []), value]);
  root.walk((n) => {
    if (n.type === 'decl' && propOf(n).startsWith('--')) add(propOf(n), n.value);
    const registered = initialValueOf(n as PreprocessorNode);
    if (registered !== null && n.type === 'decl') add(registered, n.value);
    for (const d of applyDeclarations(n as PreprocessorNode)) if (d.prop.startsWith('--')) add(d.prop, d.value);
  });
  return locals;
}

// The run's facts (feeds, variable definitions, functions) with this file's own added (an editor passes none).
function fileFacts(root: Root, options: PluginOptions, extraFeeds: boolean): StyleFacts {
  const own = addStyleFacts(root, emptyFacts());
  const variables = new Map(Object.entries(options.variables ?? {}).map(([name, values]) => [name, [...values]]));
  for (const [name, values] of own.variables) {
    const list = variables.get(name);
    if (list === undefined) variables.set(name, [...values]);
    else for (const v of values) if (!list.includes(v)) list.push(v);
  }
  const feeds = new Map<string, Set<FeedKey>>();
  for (const [name, keys] of Object.entries(options.feeds ?? {})) addFeed(feeds, name, keys as FeedKey[]);
  if (extraFeeds) {
    for (const [name, keys] of own.feeds) addFeed(feeds, name, [...keys]);
    // the run's feeds come closed over the run's aliases (collectScope); the file's own close here, as in an editor
    propagateFeeds(feeds, own.aliases);
  }
  return { feeds, variables, functions: new Set([...(options.functions ?? []), ...own.functions]), aliases: own.aliases };
}

// The scope for one node: the variables its enclosing mixin, function or loop binds are never judged.
function withLocals(node: ChildNode, scope: ValueScope): ValueScope {
  const localVariables = localVariablesOf(node as PreprocessorNode);
  return localVariables.size === 0 ? scope : { ...scope, localVariables };
}

type Check = (node: ChildNode, scope: ValueScope) => Violation[];

function defineRule(ruleName: string, check: Check, extraFeeds: boolean) {
  const messages = ruleMessages(ruleName, { rejected: (m: string) => m });
  const rule: stylelint.Rule = (primary, secondary) => {
    return (root, result) => {
      const valid = validateOptions(
        result,
        ruleName,
        { actual: primary, possible: [true] },
        { actual: secondary, possible: POSSIBLE_OPTIONS, optional: true },
      );
      if (!valid) return;
      const options = (secondary ?? {}) as PluginOptions;
      if (isGenerated(root, options, result)) return;
      let registry = options.registry;
      if (!registry && options.registryPath) {
        try {
          registry = readRegistryFile(options.registryPath);
        } catch (err) {
          result.warn(`${ruleName}: cannot read registry "${options.registryPath}": ${(err as Error).message}`, { stylelintType: 'invalidOption' } as never);
          return;
        }
      }
      if (!registry) {
        result.warn(`${ruleName}: set the "registry" or "registryPath" option`, { stylelintType: 'invalidOption' } as never);
        return;
      }
      // a <style> block in a language izzy-ds can't check (the kit's postcss-html syntax leaves it an empty, marked
      // root): said once, by the use rule; izzy-ds check puts the file in failed before it lints
      if ((root.raws as Record<string, unknown>)[UNSUPPORTED_BLOCK] === true) {
        const lang = (root.source as { lang?: string } | undefined)?.lang ?? 'unknown';
        // an empty block has nothing to check
        if (ruleName === RULES.use && (root.source?.input.css ?? '').trim() !== '') report({ result, ruleName, message: messages.rejected(unsupportedBlockMessage(lang)), node: root as never });
        return;
      }
      const facts = fileFacts(root, options, extraFeeds);
      const scope: ValueScope = {
        index: indexOf(registry, options.tailwind),
        prefix: registry.prefix,
        locals: fileLocals(root),
        feeds: facts.feeds,
        variables: facts.variables,
        unknownVariables: options.unknownVariables ?? 'report',
        functions: facts.functions,
      };
      root.walk((node) => {
        for (const v of check(node, scope)) report({ result, ruleName, message: messages.rejected(v.message), node });
      });
    };
  };
  rule.ruleName = ruleName;
  rule.messages = messages;
  rule.meta = { url: 'https://github.com/IZZY-Agency/izzy-ds' };
  return createPlugin(ruleName, rule);
}

// Each custom property definition a node makes, with how a finding names it: a declaration, an `@property`
// initial-value (judged under the registered name), and each `[--x:v]` class of an `@apply`.
function definitionsAt(n: ChildNode): { name: string; value: string; label: string | null }[] {
  if (n.type === 'decl' && propOf(n).startsWith('--')) return [{ name: propOf(n), value: n.value, label: null }];
  const registered = initialValueOf(n as PreprocessorNode);
  if (registered !== null && n.type === 'decl') return [{ name: registered, value: n.value, label: null }];
  return applyDeclarations(n as PreprocessorNode).filter((x) => x.prop.startsWith('--')).map((x) => ({ name: x.prop, value: x.value, label: x.token }));
}
const labelled = (label: string | null, v: Violation): Violation => (label === null ? v : { ...v, message: `${classLabel(label)}${v.message}` });

// Declarations in constrained properties, and the arguments of mixin calls (`@include pad(13px)`, Less `.pad(13px)`).
const registryOnly = defineRule(
  RULES.use,
  (n, scope) => {
    if (n.type === 'decl') return propOf(n).startsWith('--') ? [] : checkUse(propOf(n), n.value, withLocals(n, scope));
    const call = callOf(n as PreprocessorNode);
    return call === null ? [] : checkArguments(call.callee, call.args, withLocals(n, scope));
  },
  false,
);
// Custom property definitions holding a raw value; a registry name is the redeclaration rule's.
const noRawCustomProperty = defineRule(
  RULES.declaration,
  (n, scope) =>
    definitionsAt(n).flatMap((d) => checkCustomProperty(d.name, d.value, scope).filter((v) => v.kind === 'raw-custom-property').map((v) => labelled(d.label, v))),
  true,
);
// A registry custom property redeclared outside generated files: declared, registered with `@property`, or set by an
// `@apply [--x:v]` class.
const registryRedeclared = defineRule(
  RULES.redeclare,
  (n, scope) => {
    const registered = registeredName(n as PreprocessorNode);
    if (registered !== null) return checkCustomProperty(registered, '', scope).filter((v) => v.kind === 'token-redeclared');
    if (initialValueOf(n as PreprocessorNode) !== null) return []; // reported once, on its @property
    return definitionsAt(n).flatMap((d) => checkCustomProperty(d.name, d.value, scope).filter((v) => v.kind === 'token-redeclared').map((v) => labelled(d.label, v)));
  },
  false,
);
// The Tailwind arbitrary values of an `@apply`, judged as the template scanner judges class attributes.
const tailwindArbitraryValue = defineRule(
  RULES.apply,
  (n, scope) =>
    applyDeclarations(n as PreprocessorNode)
      .filter((d) => !d.prop.startsWith('--'))
      .flatMap((d) => checkUse(d.prop, d.value, withLocals(n, scope)).map((v) => labelled(d.token, v))),
  false,
);
// SCSS `$x: …` and Less `@x: …` definitions, judged as custom properties are; and mixin and function parameter
// defaults, judged the same way, a parameter feeding what its own body uses it in.
const noRawPreprocessorVariable = defineRule(
  RULES.variable,
  (n, scope) => {
    const def = definitionOf(n as PreprocessorNode);
    if (def !== null) return checkPreprocessorVariable(def.name, def.value, scope);
    const defaults = parameterDefaultsOf(n as PreprocessorNode);
    if (defaults.length === 0) return [];
    const feeds = bodyFeeds(n as PreprocessorNode);
    return defaults.flatMap((d) => checkPreprocessorVariable(d.name, d.value, { feeds }));
  },
  true,
);

// ---- the motion rules (unslop plan Task 3) ----

// A style attribute in a markup file (PR #16 rounds 5 and 6, rows 16 and 13): whether its motion is the element's own
// depends on the element (a component, a spread attribute, a bound style, a repeated style attribute), which only the
// template pass sees, so it judges them, in every mode. stylelint keeps judging their values. postcss-html gives each
// style attribute a root of its own, read once per root (PR #16 round 7, row 15).
const templateStyle = (root: Root): boolean => (root as Root & { source?: { inline?: boolean } }).source?.inline === true;

/**
 * The motion rules' reading of one root (stylesheetMotion on its declarations, a markup file's style attribute giving
 * none), or the reason it failed (PR #16 round 7, row 15). Its declarations are collected with a stack of its own, never
 * postcss's recursive walk (round 7, row 15's audit).
 */
export function motionOfRoot(root: Root): ReturnType<typeof stylesheetMotion<Declaration>> | { failed: string } {
  const decls: Declaration[] = [];
  if (!templateStyle(root)) {
    const stack: ChildNode[] = [...root.nodes].reverse();
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.type === 'decl') decls.push(node);
      else if ('nodes' in node && node.nodes !== undefined) for (let i = node.nodes.length - 1; i >= 0; i--) stack.push(node.nodes[i]!);
    }
  }
  try {
    return stylesheetMotion(decls);
  } catch (err) {
    return { failed: err instanceof Error ? err.message : String(err) };
  }
}
// motionOfRoot, made once per root for all three rules; and whether its failure has been reported, once per root.
const motionOf = new WeakMap<Root, ReturnType<typeof motionOfRoot>>();
const failureReported = new WeakSet<Root>();
function readMotion(root: Root): ReturnType<typeof motionOfRoot> {
  let read = motionOf.get(root);
  if (read === undefined) motionOf.set(root, (read = motionOfRoot(root)));
  return read;
}

// A motion rule: every declaration block (a rule's or at-rule's own declarations, PR #16 row 5) through
// stylesheetMotion, keeping its own rule's violations, each on the declaration it sits on. It reads no registry, so it
// needs no option; it accepts the registry rules' options, so a config can enable every rule alike, and skips generated
// files as they do. When the motion rules throw, the first of them to run says so once, on the root, naming the file and
// the reason; the other rules' findings stay (PR #16 rounds 6 and 7, rows 2 and 15).
function defineMotionRule(ruleName: string, motionRule: MotionRule) {
  const messages = ruleMessages(ruleName, { rejected: (m: string) => m });
  const rule: stylelint.Rule = (primary, secondary) => {
    return (root, result) => {
      const valid = validateOptions(
        result,
        ruleName,
        { actual: primary, possible: [true] },
        { actual: secondary, possible: POSSIBLE_OPTIONS, optional: true },
      );
      if (!valid) return;
      const options = (secondary ?? {}) as PluginOptions;
      if (isGenerated(root, options, result)) return;
      const found = readMotion(root);
      if ('failed' in found) {
        if (failureReported.has(root)) return;
        failureReported.add(root);
        report({ result, ruleName, message: messages.rejected(motionFailure(root.source?.input.file ?? 'this stylesheet', found.failed)), node: root as never });
        return;
      }
      for (const { decl, violation: v } of found) {
        if (v.rule === motionRule) report({ result, ruleName, message: messages.rejected(v.message), node: decl });
      }
    };
  };
  rule.ruleName = ruleName;
  rule.messages = messages;
  rule.meta = { url: 'https://github.com/IZZY-Agency/izzy-ds' };
  return createPlugin(ruleName, rule);
}

const transitionAll = defineMotionRule(RULES.transitionAll, 'web/transition-all');
const animatedLayoutProperty = defineMotionRule(RULES.layoutProperty, 'web/animated-layout-property');
const hoverScale = defineMotionRule(RULES.hoverScale, 'web/hover-scale');

export default [
  registryOnly, noRawCustomProperty, registryRedeclared, noRawPreprocessorVariable, tailwindArbitraryValue,
  transitionAll, animatedLayoutProperty, hoverScale,
];
