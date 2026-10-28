// The three izzy-ds stylelint rules (Plan 4 Task 3). Built to dist/web/stylelint-plugin.js, because stylelint loads
// plugins with native import(); see pluginPath().
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Declaration, Root } from 'postcss';
import stylelint from 'stylelint';
import { packageRoot } from '../../../core/package-root.js';
import { indexRegistry, type Registry, type RegistryToken } from '../../../core/registry.js';
import { groupsOf } from './constrained.js';
import { checkCustomProperty, checkUse, type ValueScope, type Violation } from './value-check.js';

const { createPlugin, utils: { report, ruleMessages, validateOptions } } = stylelint;

export const RULES = {
  use: 'izzy-ds/registry-only',
  declaration: 'izzy-ds/no-raw-custom-property',
  redeclare: 'izzy-ds/no-token-redeclare',
} as const;

export interface PluginOptions {
  registry?: Registry;
  registryPath?: string; // editor use: read with readFileSync, relative to process.cwd()
  tailwind?: Record<string, string>; // Tailwind theme variable -> registry token name
  feeds?: string[];
  generated?: string[]; // globs, repo-relative to process.cwd(): generated files are exempt
}

/** The built plugin file stylelint loads with import() (it can't load src/*.ts). */
export function pluginPath(): string {
  return path.join(packageRoot(), 'dist/web/stylelint-plugin.js');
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

function isGenerated(root: Root, generated: string[] | undefined): boolean {
  const file = root.source?.input.file;
  if (!file || !generated || generated.length === 0) return false;
  const rel = path.relative(process.cwd(), file).split(path.sep).join('/');
  return generated.some((g) => path.posix.matchesGlob(rel, g));
}

const VAR_REF = /var\(\s*(--[^,)\s]+)/g;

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

// Custom properties this file uses in constrained properties.
function fileFeeds(root: Root): Set<string> {
  const feeds = new Set<string>();
  root.walkDecls((d) => {
    if (groupsOf(d.prop).length === 0) return;
    for (const m of d.value.matchAll(VAR_REF)) feeds.add(m[1]!);
  });
  return feeds;
}

type Check = (decl: Declaration, scope: ValueScope) => Violation[];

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
      if (isGenerated(root, options.generated)) return;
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
      const scope: ValueScope = { index: indexOf(registry, options.tailwind), locals: fileLocals(root), feeds };
      root.walkDecls((decl) => {
        for (const v of check(decl, scope)) {
          report({ result, ruleName, message: messages.rejected(v.message), node: decl });
        }
      });
    };
  };
  rule.ruleName = ruleName;
  rule.messages = messages;
  rule.meta = { url: 'https://github.com/IZZY-Agency/izzy-ds' };
  return createPlugin(ruleName, rule);
}

const registryOnly = defineRule(
  RULES.use,
  (d, scope) => (d.prop.startsWith('--') ? [] : checkUse(d.prop, d.value, scope)),
  false,
);
const noRawCustomProperty = defineRule(
  RULES.declaration,
  (d, scope) => {
    if (!d.prop.startsWith('--')) return [];
    return checkCustomProperty(d.prop, d.value, scope).filter((v) => v.kind === 'raw-custom-property');
  },
  true,
);
const noTokenRedeclare = defineRule(
  RULES.redeclare,
  (d, scope) => {
    if (!d.prop.startsWith('--')) return [];
    return checkCustomProperty(d.prop, d.value, scope).filter((v) => v.kind === 'token-redeclared');
  },
  false,
);

export default [registryOnly, noRawCustomProperty, noTokenRedeclare];
