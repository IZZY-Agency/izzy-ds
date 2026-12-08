// The detekt configuration the source stage hands both engines (Plan 6 Task 8): the registry allowlist of the use rule
// and the generated Material aliases, plus Compose's Material2 rule when the optional compose-rules pack is on. It is
// read on top of detekt's and each plugin's defaults (`--build-upon-default-config`), so it holds only what izzy-ds
// sets. Every value goes through yamlScalar.
import { yamlScalar } from '../../core/escape.js';
import type { Registry } from '../../core/registry.js';
import { byCodePoint } from '../../core/order.js';
import { kotlinSymbolKey } from './kotlin-text.js';
import type { M3Mapping } from './m3-roles.js';
import type { AndroidOptions } from './options.js';
import { androidAliases } from './suppressions.js';
import type { Engine } from './tools.js';

function list(indent: string, values: string[]): string {
  return values.length === 0 ? ' []\n' : `\n${values.map((v) => `${indent}- ${yamlScalar(v)}\n`).join('')}`;
}

/**
 * `IzzyDs.analysedFilesReport`: the absolute path where the kit's file listener writes the files every kit rule was
 * given and detekt finished (S01 of PR #108); one per chunk, inside the run's own folder. `processors.active` keeps
 * detekt's file listeners, the kit's among them, on.
 * `IzzyDs.DsTokenUse.registrySymbols`: the bare Kotlin symbol of every registry token that has one (a `fontFamily`
 * token has none: Global Constraints); `aliasSymbols`: the Material role aliases. The engine changes nothing: both read
 * the same keys (Plan 6 Task 8), and the parameter stays so a later engine difference has one place to go.
 */
export function renderDetektYaml(registry: Registry, roles: M3Mapping, options: AndroidOptions, engine: Engine, analysedFilesReport: string): string {
  void engine;
  const symbols = [...new Set(registry.tokens.filter((t) => t.type !== 'fontFamily').map((t) => kotlinSymbolKey(t.names.android)))].sort(byCodePoint);
  const aliases = Object.keys(androidAliases(roles)).sort(byCodePoint);
  let out = '# Written by izzy-ds for one check run; never edit it.\n';
  out += `IzzyDs:\n  active: true\n  analysedFilesReport: ${yamlScalar(analysedFilesReport)}\n  DsTokenUse:\n    active: true\n`;
  out += `    registrySymbols:${list('      ', symbols)}`;
  out += `    aliasSymbols:${list('      ', aliases)}`;
  out += 'processors:\n  active: true\n';
  if (options.composeRules) out += 'Compose:\n  Material2:\n    active: true\n';
  return out;
}
