// Whether a Swift file declares the gallery registry (review L02): the Swift checker's `registry` answer, from the file's
// syntax tree. A comment, a string or a use of the name (the gallery modifier, on one line or several) is not a
// declaration. The install asks only about the files whose text holds the name: a file without it declares none.
import { z } from 'zod';
import type { IosDeps } from '../deps.js';
import { spawnChecker } from '../source/checker.js';
import { IosInstallError } from './error.js';

/** The gallery registry's type name (templates.ts galleryStatesSwift, Registry.swift `registryTypeName`). */
export const REGISTRY = 'IzzyGalleryStates';
/** The version of the checker's `registry` request and answer (Registry.swift `registryVersion`). */
export const REGISTRY_PROTOCOL = 1;

const answerSchema = z.strictObject({ version: z.literal(REGISTRY_PROTOCOL), declared: z.boolean(), message: z.string().optional() });

/**
 * Whether `file` (its `text` as read) declares IzzyGalleryStates at its top level. A text without the name declares none
 * and the checker is not asked. When the checker can't tell (a syntax error) or can't be asked, an IosInstallError naming
 * the file ends with `advice`.
 */
export async function declaresRegistry(root: string, file: string, text: string, deps: IosDeps, advice: string): Promise<boolean> {
  if (!text.includes(REGISTRY)) return false;
  const cannot = (why: string) => new IosInstallError(file, `${why}, so izzy-ds can't tell whether it declares the gallery registry ${REGISTRY}: ${advice}`);
  let raw: unknown;
  try {
    raw = await spawnChecker('registry', ['--request', '-'], deps, root, JSON.stringify({ version: REGISTRY_PROTOCOL, file, text }));
  } catch (err) {
    throw cannot((err as Error).message);
  }
  const parsed = answerSchema.safeParse(raw);
  if (!parsed.success) throw cannot(`the Swift checker's answer doesn't fit what izzy-ds asked (${parsed.error.issues[0]?.message ?? 'unknown shape'})`);
  if (parsed.data.message !== undefined) throw cannot(parsed.data.message);
  return parsed.data.declared;
}
