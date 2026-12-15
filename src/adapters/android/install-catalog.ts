// A reader for the one TOML shape a Gradle version catalog has (Plan 6 Task 11): `[versions]`, `[libraries]`, `[plugins]`
// and `[bundles]` tables of `key = value` lines, a value being a string, a number, a boolean, an array or an inline table
// (`{ id = "x", version.ref = "y" }`), all on one line. A line it can't read to its end is reported, never guessed at.
export type TomlValue = string | number | boolean | TomlValue[] | { [key: string]: TomlValue };

export interface CatalogEntry {
  value: TomlValue;
  line: number;
}
export interface Catalog {
  tables: Record<string, Map<string, CatalogEntry>>;
  unreadable: number[]; // lines of an entry this reader could not read
}

class Value {
  private i = 0;
  private readonly s: string;
  constructor(s: string) {
    this.s = s;
  }
  done(): boolean {
    this.ws();
    return this.i >= this.s.length;
  }
  private ws(): void {
    while (this.i < this.s.length && /\s/.test(this.s[this.i]!)) this.i++;
  }
  parse(): TomlValue {
    this.ws();
    const c = this.s[this.i];
    if (c === '"' || c === "'") return this.string(c);
    if (c === '{') return this.table();
    if (c === '[') return this.array();
    const m = /^[^\s,}\]]+/.exec(this.s.slice(this.i));
    if (m === null) throw new Error('a value is missing');
    this.i += m[0].length;
    if (m[0] === 'true' || m[0] === 'false') return m[0] === 'true';
    if (/^[+-]?\d[\d_]*(\.\d+)?$/.test(m[0])) return Number(m[0].replaceAll('_', ''));
    throw new Error(`can't read ${m[0]}`);
  }
  private string(q: string): string {
    const triple = this.s.startsWith(q.repeat(3), this.i);
    if (triple) throw new Error('a multi-line string');
    let k = this.i + 1;
    let out = '';
    while (k < this.s.length && this.s[k] !== q) {
      if (q === '"' && this.s[k] === '\\') {
        const e = this.s[k + 1];
        const map: Record<string, string> = { n: '\n', t: '\t', '"': '"', '\\': '\\' };
        if (e === undefined || map[e] === undefined) throw new Error('an escape izzy-ds does not read');
        out += map[e];
        k += 2;
      } else out += this.s[k++];
    }
    if (k >= this.s.length) throw new Error('a string is never closed');
    this.i = k + 1;
    return out;
  }
  private array(): TomlValue[] {
    this.i++;
    const out: TomlValue[] = [];
    for (;;) {
      this.ws();
      if (this.s[this.i] === ']') {
        this.i++;
        return out;
      }
      out.push(this.parse());
      this.ws();
      if (this.s[this.i] === ',') this.i++;
      else if (this.s[this.i] !== ']') throw new Error('an array is not closed');
    }
  }
  private table(): { [key: string]: TomlValue } {
    this.i++;
    const out: { [key: string]: TomlValue } = {};
    for (;;) {
      this.ws();
      if (this.s[this.i] === '}') {
        this.i++;
        return out;
      }
      const key = /^[A-Za-z0-9_.-]+|^"[^"]*"/.exec(this.s.slice(this.i));
      if (key === null) throw new Error('a key is missing');
      this.i += key[0].length;
      this.ws();
      if (this.s[this.i] !== '=') throw new Error('"=" is missing');
      this.i++;
      const value = this.parse();
      setPath(out, key[0].replaceAll('"', '').split('.'), value);
      this.ws();
      if (this.s[this.i] === ',') this.i++;
      else if (this.s[this.i] !== '}') throw new Error('an inline table is not closed');
    }
  }
}

function setPath(target: { [key: string]: TomlValue }, parts: string[], value: TomlValue): void {
  let at = target;
  for (const part of parts.slice(0, -1)) {
    const next = at[part];
    if (typeof next !== 'object' || next === null || Array.isArray(next)) at[part] = {};
    at = at[part] as { [key: string]: TomlValue };
  }
  at[parts.at(-1)!] = value;
}

// A `#` comment's start, outside a quoted string.
function commentAt(line: string): number {
  let q: string | null = null;
  for (let k = 0; k < line.length; k++) {
    const c = line[k]!;
    if (q !== null) {
      if (c === '\\' && q === '"') k++;
      else if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === '#') return k;
  }
  return -1;
}

export function parseCatalog(text: string): Catalog {
  const catalog: Catalog = { tables: {}, unreadable: [] };
  let table = '';
  text.split(/\r\n|\n|\r/).forEach((raw, index) => {
    const at = commentAt(raw);
    const line = (at < 0 ? raw : raw.slice(0, at)).trim();
    if (line === '') return;
    const header = /^\[([A-Za-z0-9_.-]+)\]$/.exec(line);
    if (header !== null) {
      table = header[1]!;
      catalog.tables[table] ??= new Map();
      return;
    }
    const eq = /^("[^"]*"|[A-Za-z0-9_.-]+)\s*=\s*(.*)$/.exec(line);
    if (eq === null) {
      catalog.unreadable.push(index + 1);
      return;
    }
    try {
      const reader = new Value(eq[2]!);
      const value = reader.parse();
      if (!reader.done()) throw new Error('text after the value');
      (catalog.tables[table] ??= new Map()).set(eq[1]!.replaceAll('"', ''), { value, line: index + 1 });
    } catch {
      catalog.unreadable.push(index + 1);
    }
  });
  return catalog;
}

/** Gradle's accessor for a catalog key: `-`, `_` and `.` all separate the parts. */
export const accessorOf = (key: string): string => key.split(/[-_.]/).join('.');

export interface ResolvedVersion {
  text: string | null; // null: the entry names no version, or one that isn't a plain string
  unreadable: boolean; // a version that is there but can't be read as one plain version (a rich version, a missing ref)
  line: number; // the line the version is written on in the catalog
}

/** The version of a `[plugins]` or `[libraries]` entry: its own string, or the `[versions]` entry it references. */
export function versionOf(catalog: Catalog, entry: CatalogEntry): ResolvedVersion {
  const v = entry.value;
  if (typeof v === 'string') {
    const parts = v.split(':');
    return parts.length >= 2 && parts.at(-1) !== '' ? { text: parts.at(-1)!, unreadable: false, line: entry.line } : { text: null, unreadable: false, line: entry.line };
  }
  if (typeof v !== 'object' || Array.isArray(v)) return { text: null, unreadable: true, line: entry.line };
  const version = v.version;
  if (version === undefined) return { text: null, unreadable: false, line: entry.line };
  if (typeof version === 'string') return { text: version, unreadable: false, line: entry.line };
  if (typeof version === 'object' && !Array.isArray(version) && typeof version.ref === 'string' && Object.keys(version).length === 1) {
    const ref = catalog.tables.versions?.get(version.ref);
    if (ref !== undefined && typeof ref.value === 'string') return { text: ref.value, unreadable: false, line: ref.line };
    return { text: null, unreadable: true, line: ref?.line ?? entry.line };
  }
  return { text: null, unreadable: true, line: entry.line };
}

/** The plugin id of a `[plugins]` entry, or null. */
export function pluginIdOf(entry: CatalogEntry): string | null {
  const v = entry.value;
  if (typeof v === 'string') return v.split(':')[0] ?? null;
  if (typeof v === 'object' && !Array.isArray(v) && typeof v.id === 'string') return v.id;
  return null;
}

/** The `group:name` of a `[libraries]` entry, or null. */
export function moduleOf(entry: CatalogEntry): string | null {
  const v = entry.value;
  if (typeof v === 'string') return v.split(':').slice(0, 2).join(':');
  if (typeof v === 'object' && !Array.isArray(v)) {
    if (typeof v.module === 'string') return v.module;
    if (typeof v.group === 'string' && typeof v.name === 'string') return `${v.group}:${v.name}`;
  }
  return null;
}
