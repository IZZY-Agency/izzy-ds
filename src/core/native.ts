import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { packageRoot } from './package-root.js';
import { readBytesSafe, readTextSafe, resolveInside, sha256, UnsafePathError } from './safe-fs.js';
import type { NativeManifest } from './seams.js';

/** The package folder the native kit files and their manifest ship in: a package path under it is a native file. */
export const NATIVE_DIR = 'native-dist';
const MANIFEST_REL = `${NATIVE_DIR}/manifest.json`;

export class NativeIntegrityError extends Error {
  readonly path: string;
  constructor(path: string, message?: string) {
    super(message ?? `native integrity check failed for ${JSON.stringify(path)}`);
    this.name = 'NativeIntegrityError';
    this.path = path;
  }
}

const manifestSchema = z.object({
  version: z.literal(1),
  files: z.record(z.string(), z.string().regex(/^sha256:[0-9a-f]{64}$/)),
});

/**
 * Reads `<pkgRoot>/native-dist/manifest.json`. An `lstat` first refuses any symlink, even one pointing inside the
 * package, and anything that isn't a regular file (a FIFO would block the read); readTextSafe then reads it contained
 * and no-follow. A manifest that fails the `lstat` check, resolves outside the package, can't be read, isn't valid
 * JSON or doesn't match the schema throws NativeIntegrityError.
 */
export async function loadNativeManifest(pkgRoot: string = packageRoot()): Promise<NativeManifest> {
  let text: string;
  try {
    const st = await lstat(join(pkgRoot, MANIFEST_REL));
    if (st.isSymbolicLink()) throw new NativeIntegrityError(MANIFEST_REL, `${MANIFEST_REL} is a symlink`);
    if (!st.isFile()) throw new NativeIntegrityError(MANIFEST_REL, `${MANIFEST_REL} is not a regular file`);
    text = await readTextSafe(pkgRoot, MANIFEST_REL);
  } catch (err) {
    if (err instanceof NativeIntegrityError) throw err;
    throw new NativeIntegrityError(MANIFEST_REL, `${MANIFEST_REL} cannot be read: ${(err as Error).message}`);
  }
  return parseNativeManifest(text);
}

/** The native manifest `text` holds, validated as loadNativeManifest validates it (NativeIntegrityError otherwise). */
export function parseNativeManifest(text: string): NativeManifest {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new NativeIntegrityError(MANIFEST_REL, `${MANIFEST_REL} is not valid JSON`);
  }
  const parsed = manifestSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    throw new NativeIntegrityError(MANIFEST_REL, `${MANIFEST_REL} is invalid: ${issues}`);
  }
  return parsed.data;
}

/**
 * Absolute path of the manifest-listed native file `rel`, after checking it is on disk, a regular file (not a
 * symlink, and not a FIFO or anything else a read could block on), inside the package, and has the manifest digest. The bytes hashed come from a contained no-follow read (readBytesSafe): an
 * escaping `rel`, or a file swapped for a symlink after the check, rejects with UnsafePathError. Callers must run
 * the returned path immediately (the hook re-verifies per run): between this check and the exec, the file can
 * still change.
 */
export async function verifiedNativePath(rel: string, pkgRoot: string = packageRoot()): Promise<string> {
  const manifest = await loadNativeManifest(pkgRoot);
  const expected = Object.hasOwn(manifest.files, rel) ? manifest.files[rel] : undefined;
  if (expected === undefined) throw new NativeIntegrityError(rel, `${JSON.stringify(rel)} is not listed in ${MANIFEST_REL}`);
  let st;
  try {
    st = await lstat(join(pkgRoot, rel));
  } catch {
    throw new NativeIntegrityError(rel, `${JSON.stringify(rel)} is missing on disk`);
  }
  if (st.isSymbolicLink()) throw new NativeIntegrityError(rel, `${JSON.stringify(rel)} is a symlink`);
  if (!st.isFile()) throw new NativeIntegrityError(rel, `${JSON.stringify(rel)} is not a regular file`);
  let bytes: Uint8Array;
  try {
    bytes = await readBytesSafe(pkgRoot, rel);
  } catch (err) {
    if (err instanceof UnsafePathError) throw err;
    throw new NativeIntegrityError(rel, `${JSON.stringify(rel)} cannot be read`);
  }
  if (sha256(bytes) !== expected) throw new NativeIntegrityError(rel, `${JSON.stringify(rel)} does not match its manifest digest`);
  return resolveInside(pkgRoot, rel);
}
