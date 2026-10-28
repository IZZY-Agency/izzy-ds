// Token usage in Kotlin source (Plan 6 Task 6).
import type { RegistryToken } from '../../core/registry.js';
import { kotlinSymbolKey, splitKotlin } from './kotlin-text.js';

const IDENT = '(?:`[^`\\n]+`|[A-Za-z_][A-Za-z0-9_]*)';
const CHAIN = new RegExp(`${IDENT}(?:\\s*\\??\\.\\s*${IDENT})+`, 'g');

/**
 * Sorted, unique registry token names used in `src`: `Ds*` properties (matched on the android name after
 * `kotlinSymbolKey`) and the `MaterialTheme.*` aliases. Comments and string text are ignored; `${…}` code counts.
 */
export function tokenUsageInSource(src: string, index: Map<string, RegistryToken>, aliases: Record<string, string>): string[] {
  const { code } = splitKotlin(src);
  const body = code
    .split('\n')
    .map((l) => (/^\s*(?:import|package)\s/.test(l) ? ' '.repeat(l.length) : l))
    .join('\n');
  const used = new Set<string>();
  const resolve = (key: string): string | undefined => {
    const alias = aliases[key];
    if (alias !== undefined) return alias;
    const token = index.get(key);
    return token && token.names.android === key ? token.name : undefined;
  };
  for (const m of body.matchAll(CHAIN)) {
    const segments = kotlinSymbolKey(m[0]).replace(/\s+/g, '').replaceAll('?.', '.').split('.');
    for (let start = 0; start < segments.length - 1; start++) {
      for (let end = segments.length; end > start + 1; end--) {
        const name = resolve(segments.slice(start, end).join('.'));
        if (name !== undefined) {
          used.add(name);
          break;
        }
      }
    }
  }
  return [...used].sort();
}
