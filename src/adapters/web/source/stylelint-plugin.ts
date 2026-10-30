// The izzy-ds stylelint rules (Plan 4 Task 3; the preprocessor-variable rule from the Task 4 review; @property and
// @apply from the PR #13 review). Built to dist/web/stylelint-plugin.js, because stylelint loads plugins with native
// import(); see pluginPath().
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { ChildNode, Container, Root } from 'postcss';
import stylelint from 'stylelint';
import { indexRegistry, type Registry, type RegistryToken } from '../../../core/registry.js';
import {
  addFeed,
  addStyleFacts,
  applyDeclarations,
  callOf,
  constrainedFeeds,
  definitionOf,
  emptyFacts,
  localVariablesOf,
  parameterDefaultsOf,
  type PreprocessorNode,
  type StyleFacts,
} from './preprocessor.js';
import { RULES, UNSUPPORTED_BLOCK, unsupportedBlockMessage } from './stylelint-rules.js';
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

function isGenerated(root: Root, generated: string[] | undefined, base: string | undefined): boolean {
  const file = root.source?.input.file;
  if (!file || !generated || generated.length === 0) return false;
  const rel = path.relative(path.resolve(base ?? process.cwd()), file).split(path.sep).join('/');
  return generated.some((g) => path.posix.matchesGlob(rel, g));
}

// `@property --x { initial-value: … }`: the registered name, for the at-rule itself and for its descriptors.
function registeredName(node: { type: string; name?: string; params?: string } | undefined): string | null {
  return node?.type === 'atrule' && node.name?.toLowerCase() === 'property' ? (node.params ?? '').trim() : null;
}
const initialValueOf = (d: ChildNode) => (d.type === 'decl' && d.prop.toLowerCase() === 'initial-value' ? registeredName(d.parent as PreprocessorNode | undefined) : null);

// Every definition of each custom property (declarations, `@property` initial values, `@apply [--x:v]`): a use is
// accepted when any one of them is.
function fileLocals(root: Root): Map<string, string[]> {
  const locals = new Map<string, string[]>();
  const add = (name: string, value: string) => locals.set(name, [...(locals.get(name) ?? []), value]);
  root.walk((n) => {
    if (n.type === 'decl' && n.prop.startsWith('--')) add(n.prop, n.value);
    const registered = initialValueOf(n);
    if (registered !== null && n.type === 'decl') add(registered, n.value);
    for (const d of applyDeclarations(n as PreprocessorNode)) if (d.prop.startsWith('--')) add(d.prop, d.value);
  });
  return locals;
}

// What a mixin's or function's own body uses in constrained properties: what its parameters feed.
function bodyFeeds(node: Container): Map<string, Set<FeedKey>> {
  const feeds = new Map<string, Set<FeedKey>>();
  node.walkDecls((d) => {
    for (const f of constrainedFeeds(d)) addFeed(feeds, f.name, f.keys);
  });
  return feeds;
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
  if (extraFeeds) for (const [name, keys] of own.feeds) addFeed(feeds, name, [...keys]);
  return { feeds, variables, functions: new Set([...(options.functions ?? []), ...own.functions]) };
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
      if (isGenerated(root, options.generated, options.root)) return;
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

const customProperty = (n: ChildNode) => (n.type === 'decl' && n.prop.startsWith('--') ? n : null);

// Each custom property definition a node makes, with how a finding names it: a declaration, an `@property`
// initial-value (judged under the registered name), and each `[--x:v]` class of an `@apply`.
function definitionsAt(n: ChildNode): { name: string; value: string; label: string | null }[] {
  const d = customProperty(n);
  if (d !== null) return [{ name: d.prop, value: d.value, label: null }];
  const registered = initialValueOf(n);
  if (registered !== null && n.type === 'decl') return [{ name: registered, value: n.value, label: null }];
  return applyDeclarations(n as PreprocessorNode).filter((x) => x.prop.startsWith('--')).map((x) => ({ name: x.prop, value: x.value, label: x.token }));
}
const labelled = (label: string | null, v: Violation): Violation => (label === null ? v : { ...v, message: `Tailwind arbitrary value "${label}": ${v.message}` });

// Declarations in constrained properties, and the arguments of mixin calls (`@include pad(13px)`, Less `.pad(13px)`).
const registryOnly = defineRule(
  RULES.use,
  (n, scope) => {
    if (n.type === 'decl') return n.prop.startsWith('--') ? [] : checkUse(n.prop, n.value, withLocals(n, scope));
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
    const registered = registeredName(n);
    if (registered !== null) return checkCustomProperty(registered, '', scope).filter((v) => v.kind === 'token-redeclared');
    if (initialValueOf(n) !== null) return []; // reported once, on its @property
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
    const feeds = bodyFeeds(n as Container);
    return defaults.flatMap((d) => checkPreprocessorVariable(d.name, d.value, { feeds }));
  },
  true,
);

export default [registryOnly, noRawCustomProperty, registryRedeclared, noRawPreprocessorVariable, tailwindArbitraryValue];
