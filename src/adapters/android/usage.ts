// Token usage in Kotlin source (Plan 6 Task 6).
import type { RegistryToken } from '../../core/registry.js';
import { kotlinSymbolKey, splitKotlin } from './kotlin-text.js';

const IDENT = '(?:`[^`\\n]+`|[A-Za-z_][A-Za-z0-9_]*)';
const CHAIN = new RegExp(`${IDENT}(?:\\s*\\??\\.\\s*${IDENT})*`, 'g');
const IMPORT = new RegExp(`^\\s*import\\s+(${IDENT}(?:\\s*\\.\\s*${IDENT})*)(?:\\s+as\\s+(${IDENT}))?`);

const segmentsOf = (chain: string): string[] => kotlinSymbolKey(chain).replace(/\s+/g, '').replaceAll('?.', '.').split('.');

/**
 * Sorted, unique registry token names used in `src`: `Ds*` properties (matched on the android name after
 * `kotlinSymbolKey`) and the `MaterialTheme.*` aliases. Comments and string text are ignored; `${…}` code counts.
 * An explicit import of a token member or of a token's owner (`import ….DsSpace.inlineMd`, `… as gap`,
 * `import ….DsColor as C`) makes its local name stand for the imported path; a token counts only when that name
 * is referenced in the body.
 */
export function tokenUsageInSource(src: string, index: Map<string, RegistryToken>, aliases: Record<string, string>): string[] {
  const { code } = splitKotlin(src);
  const resolve = (key: string): string | undefined => {
    const alias = aliases[key];
    if (alias !== undefined) return alias;
    const token = index.get(key);
    return token && token.names.android === key ? token.name : undefined;
  };

  // imports: local name -> the token path it stands for (a full key, or an owner such as `DsColor` or `MaterialTheme`)
  const imports = new Map<string, string[]>();
  let owners: Set<string> | undefined;
  const isOwner = (path: string): boolean => {
    if (!owners) {
      owners = new Set();
      const keys = [...Object.keys(aliases), ...[...index.values()].map((t) => t.names.android)];
      for (const key of keys) {
        const parts = key.split('.');
        for (let k = 1; k < parts.length; k++) owners.add(parts.slice(0, k).join('.'));
      }
    }
    return owners.has(path);
  };
  const body = code
    .split('\n')
    .map((l) => {
      if (!/^\s*(?:import|package)\s/.test(l)) return l;
      const m = IMPORT.exec(l);
      if (m) {
        const path = segmentsOf(m[1]!);
        // the longest tail of the import path that is a token key or a token owner
        for (let start = 0; start < path.length; start++) {
          const tail = path.slice(start);
          const key = tail.join('.');
          if (resolve(key) !== undefined || isOwner(key)) {
            if (m[2] !== undefined || tail.length > 1) imports.set(kotlinSymbolKey(m[2] ?? tail.at(-1)!), tail);
            break;
          }
        }
      }
      return ' '.repeat(l.length);
    })
    .join('\n');

  const used = new Set<string>();
  for (const m of body.matchAll(CHAIN)) {
    let segments = segmentsOf(m[0]);
    // an imported local name, as the head of a chain (not a member of something else)
    const local = imports.get(segments[0]!);
    if (local) {
      let k = m.index - 1;
      while (k >= 0 && /\s/.test(body[k]!)) k--;
      if (body[k] !== '.') segments = [...local, ...segments.slice(1)];
    }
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
