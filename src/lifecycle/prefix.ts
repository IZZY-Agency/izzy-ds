// The token prefix a project already has, and what to type when it has none on record (issue #140): setup refuses to
// derive a prefix for an existing token source, and the wire plan's printed setup command names --prefix for that same
// state, so both read one rule and one text.
import path from 'node:path';
import { CONFIG_PATH, parseConfig } from '../core/config.js';
import { loadRegistry, REGISTRY_PATH, RegistryError } from '../core/registry.js';
import { readTextSafe } from '../core/safe-fs.js';
import { RESOLVER_PATH } from '../tokens/resolver.js';
import { isMissing, pathExists } from './errno.js';

/** --prefix as a printed command writes it: the value is the developer's, so a placeholder stands in for it. */
export const PREFIX_PLACEHOLDER = '<prefix>';
export const PREFIX_FLAG = `--prefix ${PREFIX_PLACEHOLDER}`;

/** What goes in PREFIX_FLAG's place: the prefix the names already have, else one the developer chooses. */
export const PREFIX_CHOICE =
  `if izzy-ds generated names from this source before, it is the "prefix" field of the ${REGISTRY_PATH} or ${CONFIG_PATH} from then ` +
  '(look in the git history or another checkout): "prefix": "acme" there means --prefix acme; ' +
  'if it never did, choose one, a lowercase letter, then lowercase letters and digits, for example --prefix acme';

const UNRECORDED = `${RESOLVER_PATH} has no recorded prefix, so`;
/** The sentence after a printed command that holds PREFIX_FLAG. */
export const PREFIX_SENTENCE = `${UNRECORDED} --prefix is needed: ${PREFIX_CHOICE}.`;
/** The hint after a retry built from the reader's own flags, with PREFIX_PLACEHOLDER as its --prefix. */
export const PREFIX_RETRY_HINT = `${UNRECORDED} replace ${PREFIX_PLACEHOLDER} in it: ${PREFIX_CHOICE}`;

/**
 * What setup finds with no config to plan from: the usable prefix the token registry records, 'unrecorded' for a token
 * source with none (setup then needs --prefix), or 'no-source'. A registry that can't be read at all is thrown.
 */
export async function prefixOnRecord(root: string): Promise<{ prefix: string } | 'unrecorded' | 'no-source'> {
  let recorded: string | undefined;
  try {
    recorded = (await loadRegistry(root)).prefix;
  } catch (e) {
    if (!(e instanceof RegistryError) && !isMissing(e)) throw e;
  }
  if (recorded !== undefined && /^[a-z][a-z0-9]*$/.test(recorded)) return { prefix: recorded };
  return (await pathExists(path.join(root, ...RESOLVER_PATH.split('/')))) ? 'unrecorded' : 'no-source';
}

/**
 * True when a setup (`init --scaffold`, `adopt --import` or `adopt --home`) would refuse to go on without --prefix. A
 * config that parses holds the prefix. It only advises, so a registry that can't be read is no: setup names that
 * problem itself.
 */
export async function needsPrefix(root: string): Promise<boolean> {
  try {
    parseConfig(await readTextSafe(root, CONFIG_PATH));
    return false;
  } catch {
    return (await prefixOnRecord(root).catch(() => null)) === 'unrecorded';
  }
}
