// The four izzy-ds stylelint rules (Plan 4 Task 3; the preprocessor-variable rule from the Task 4 review). Built to
// dist/web/stylelint-plugin.js, because stylelint loads plugins with native import(); see pluginPath().
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { ChildNode, Container, Root } from 'postcss';
import stylelint from 'stylelint';
import { indexRegistry, type Registry, type RegistryToken } from '../../../core/registry.js';
import { groupsOf } from './constrained.js';
import { RULES } from './stylelint-rules.js';
import {
  callOf,
  checkArguments,
  checkCustomProperty,
  checkPreprocessorVariable,
  checkUse,
  definitionOf,
  functionDefinitionOf,
  localVariablesOf,
  parameterDefaultsOf,
  variableRefs,
  type PreprocessorNode,
  type ValueScope,
  type Violation,
} from './value-check.js';

export { pluginPath, RULES } from './stylelint-rules.js';

const { createPlugin, utils: { report, ruleMessages, validateOptions } } = stylelint;

export interface PluginOptions {
  registry?: Registry;
  registryPath?: string; // editor use: read with readFileSync, relative to process.cwd()
  tailwind?: Record<string, string>; // Tailwind theme variable -> registry token name
  feeds?: string[]; // custom properties and preprocessor variables (`$x`, `@x`) used in constrained properties in the run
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
  feeds: [isString],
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

// Every declaration of each custom property: a use is accepted when any one of them is.
function fileLocals(root: Root): Map<string, string[]> {
  const locals = new Map<string, string[]>();
  root.walkDecls(/^--/, (d) => {
    const list = locals.get(d.prop);
    if (list) list.push(d.value);
    else locals.set(d.prop, [d.value]);
  });
  return locals;
}

// Custom properties and preprocessor variables this file uses in constrained properties (a mixin's or loop's own
// variables feed nothing outside it).
function fileFeeds(root: Root): Set<string> {
  const feeds = new Set<string>();
  root.walkDecls((d) => {
    if (groupsOf(d.prop).length === 0) return;
    const refs = variableRefs(d.value);
    const locals = localVariablesOf(d as PreprocessorNode);
    for (const name of [...refs.custom, ...refs.preprocessor.filter((v) => !locals.has(v))]) feeds.add(name);
  });
  return feeds;
}

// The preprocessor variables a mixin's or function's own body uses in constrained properties: what its parameters feed.
function bodyFeeds(node: Container): Set<string> {
  const feeds = new Set<string>();
  node.walkDecls((d) => {
    if (groupsOf(d.prop).length > 0) for (const name of variableRefs(d.value).preprocessor) feeds.add(name);
  });
  return feeds;
}

// The run's SCSS functions, with this file's own added.
function fileFunctions(root: Root, run: string[] | undefined): Set<string> {
  const functions = new Set(run ?? []);
  root.walkAtRules('function', (a) => {
    const name = functionDefinitionOf(a as PreprocessorNode);
    if (name !== null) functions.add(name);
  });
  return functions;
}

// The scope for one node: the variables its enclosing mixin, function or loop binds are never judged.
function withLocals(node: ChildNode, scope: ValueScope): ValueScope {
  const localVariables = localVariablesOf(node as PreprocessorNode);
  return localVariables.size === 0 ? scope : { ...scope, localVariables };
}

// The run's preprocessor variable definitions, with this file's own added (the editor passes none of the run's).
function fileVariables(root: Root, run: Record<string, string[]> | undefined): Map<string, string[]> {
  const variables = new Map(Object.entries(run ?? {}).map(([name, values]) => [name, [...values]]));
  root.walk((node) => {
    const def = definitionOf(node);
    if (def === null) return;
    const list = variables.get(def.name);
    if (list === undefined) variables.set(def.name, [def.value]);
    else if (!list.includes(def.value)) list.push(def.value);
  });
  return variables;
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
      const feeds = new Set(options.feeds ?? []);
      if (extraFeeds) for (const f of fileFeeds(root)) feeds.add(f);
      const scope: ValueScope = {
        index: indexOf(registry, options.tailwind),
        locals: fileLocals(root),
        feeds,
        variables: fileVariables(root, options.variables),
        unknownVariables: options.unknownVariables ?? 'report',
        functions: fileFunctions(root, options.functions),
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
const noRawCustomProperty = defineRule(
  RULES.declaration,
  (n, scope) => {
    const d = customProperty(n);
    return d === null ? [] : checkCustomProperty(d.prop, d.value, scope).filter((v) => v.kind === 'raw-custom-property');
  },
  true,
);
const noTokenRedeclare = defineRule(
  RULES.redeclare,
  (n, scope) => {
    const d = customProperty(n);
    return d === null ? [] : checkCustomProperty(d.prop, d.value, scope).filter((v) => v.kind === 'token-redeclared');
  },
  false,
);
// SCSS `$x: …` and Less `@x: …` definitions, judged as custom properties are; and mixin and function parameter
// defaults, judged the same way, a parameter feeding what its own body uses it in.
const noRawPreprocessorVariable = defineRule(
  RULES.variable,
  (n, scope) => {
    const def = definitionOf(n as Parameters<typeof definitionOf>[0]);
    if (def !== null) return checkPreprocessorVariable(def.name, def.value, scope);
    const defaults = parameterDefaultsOf(n as PreprocessorNode);
    if (defaults.length === 0) return [];
    const feeds = bodyFeeds(n as Container);
    return defaults.flatMap((d) => checkPreprocessorVariable(d.name, d.value, { feeds }));
  },
  true,
);

export default [registryOnly, noRawCustomProperty, noTokenRedeclare, noRawPreprocessorVariable];
