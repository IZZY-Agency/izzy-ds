// Input digests for the rendered-result cache and attestations (spec §7.1, §7.6). A digest is over a file's raw bytes,
// read through Plan 0's contained readBytesSafe: never decoded text (decoding folds invalid bytes into U+FFFD, so two
// different files could digest alike), and never a symlink or path that leads outside the repo (refused, not hashed).
import { readBytesSafe, sha256 } from '../core/safe-fs.js';

/** Compact JSON (no whitespace) with object keys sorted at every depth, by UTF-16 code unit. Otherwise as JSON.stringify. */
export function canonicalJson(value: unknown): string {
  const out = encode(value);
  if (out === undefined) throw new TypeError(`canonicalJson: ${typeof value} is not JSON`);
  return out;
}

function encode(value: unknown): string | undefined {
  if (value !== null && typeof value === 'object' && typeof (value as { toJSON?: unknown }).toJSON === 'function') {
    return encode((value as { toJSON: () => unknown }).toJSON());
  }
  if (value === null || typeof value !== 'object') return JSON.stringify(value) as string | undefined;
  if (Array.isArray(value)) return `[${value.map((v) => encode(v) ?? 'null').join(',')}]`;
  // Built by hand: an object rebuilt in sorted order would still list integer-like keys first.
  const parts: string[] = [];
  for (const key of Object.keys(value).sort()) {
    const v = encode((value as Record<string, unknown>)[key]);
    if (v !== undefined) parts.push(`${JSON.stringify(key)}:${v}`);
  }
  return `{${parts.join(',')}}`;
}

/** sha256 of the file's raw bytes, or 'missing'. Rejects when the path is refused (UnsafePathError) or can't be read. */
export type Digester = (file: string) => Promise<string>;

// Reads in flight at once: a platform digest covers every source file, and an unbounded fan-out can run out of file
// descriptors (EMFILE) in a large repo.
const MAX_READS = 32;

/** A digester for `root`, memoised per path: each path is read once, however often and however concurrently it's asked for. */
export function createDigester(root: string): Digester {
  const memo = new Map<string, Promise<string>>();
  const limit = limiter(MAX_READS);
  return (file) => {
    let digest = memo.get(file);
    if (digest === undefined) {
      digest = limit(() => digestFile(root, file));
      memo.set(file, digest);
    }
    return digest;
  };
}

async function digestFile(root: string, file: string): Promise<string> {
  try {
    return sha256(await readBytesSafe(root, file));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
    throw err;
  }
}

// At most `max` tasks run at once. A finishing task hands its slot straight to the next waiter.
function limiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (active < max) active++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}
