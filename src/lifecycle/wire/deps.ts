// The pinned `izzy-ds` dev dependency (Plan 3 Task 4): a journaled integrate edit of `<packageDir>/package.json`, and
// the install that follows it. The edit is a surgical text edit: only the inserted or replaced member changes, so every
// other byte stays (indent, line endings, number spellings such as 1.0 or 1e3, the order of integer-like keys).
import { readJsonSource, readJsonSpans, sameJsonNode, type JsonNode } from '../json.js';
import { addMember, objectText, styleOf, type ObjectSpan } from '../json-edit.js';
import { EXACT_VERSION } from '../package.js';
import { PM_COMMANDS } from '../plan/run.js';
import type { PackageManager } from '../../core/seams.js';
import { escapeControls } from '../plan/diff.js';
import type { ApplyStep, Conflict } from '../plan/types.js';

const NAME = 'izzy-ds';
/** The pointer of wire's izzy-ds pin in package.json (its json-unset reverse; remove reads the package folder from it). */
export const DEV_DEPENDENCY_POINTER: readonly string[] = ['devDependencies', NAME];
// A plain registry semver: an exact version (what `npm install --save-exact` writes), or `^x.y.z` / `~x.y.z` (what
// `npm i -D` writes). The only existing values the step replaces. A tag, `file:`, `link:`, `workspace:`, `npm:`, git
// or URL spec, `>=`, `0.1` or `=0.1.0` is the team's own and stays a Conflict.
const EXACT = new RegExp(`^[\\^~]?${EXACT_VERSION.source.slice(1)}`); // package.ts's exact semver, with a ^ or ~ in front

/** `<packageDir>/package.json`, or `package.json` for the repo root. */
const manifestPath = (packageDir: string) => (packageDir === '.' ? 'package.json' : `${packageDir}/package.json`);

/**
 * The step that pins `izzy-ds` at exactly `version` under `devDependencies` of `<packageDir>/package.json`
 * (`pkgJson` is that file's text; a lockfile always exists, so the file does too): an `integrate` whose `after` is
 * `pkgJson` with only that member added or its value replaced, and a `json-unset` reverse whose `created` lists
 * `devDependencies` when the step made it, so `remove` gives the file back byte for byte. A Conflict, which the
 * planner puts in `plan.conflicts`, when the text isn't JSON as written (invalid, a duplicate key, nested too deep,
 * not an object), when `izzy-ds` is under `dependencies`, when `devDependencies` isn't an object, and when
 * `devDependencies` already has `izzy-ds` as anything but a plain registry semver (exact, `^x.y.z`, `~x.y.z`): a tag,
 * `file:`, `link:`, `workspace:`, `npm:`, git or URL spec is never overwritten. A plain semver is replaced by the exact
 * pin and the description names old and new; the reverse takes the key out as for a new entry (the old range isn't
 * restored). Three arguments: the file's text, the version to pin, and the packageDir (`update`, Task 14, calls it the
 * same way; it passes no kit pin, since the existing value's form alone decides).
 */
export function devDependencyStep(pkgJson: string, version: string, packageDir = '.'): ApplyStep | Conflict {
  const file = manifestPath(packageDir);
  const pin = pinOne(pkgJson, NAME, version, file);
  if ('reason' in pin) return pin;
  return {
    kind: 'integrate',
    path: file,
    before: pkgJson,
    after: pin.after,
    description: pin.replaced !== undefined && pin.replaced !== version ? `Replace ${NAME} ${pin.replaced} with the exact pin ${version} in the dev dependencies of ${file}` : `Pin ${NAME} ${version} as a dev dependency in ${file}`,
    reverse: { kind: 'json-unset', pointer: [...DEV_DEPENDENCY_POINTER], value: version, created: pin.created ? [['devDependencies']] : [] },
  };
}

/**
 * PR #29 review F01: the tools an adapter drives, pinned the way devDependencyStep pins izzy-ds, so their install is
 * the same planned edit of `<packageDir>/package.json` (in the plan's base, its diff and the rollback's copies) followed
 * by the package manager's plain install (installStep), never a package-manager command that edits the manifest
 * unplanned. Each pin follows devDependencyStep's rules (a plain registry semver is replaced by the exact pin; a tag,
 * `file:`, `workspace:`, git or URL spec, or the name under `dependencies`, is a Conflict naming it), applied one after
 * another to the same text. The step has no reverse: like an adapter's other integrate edits, `remove` undoes it
 * while package.json still holds its `after`, and otherwise leaves it and names it in the plan's notes (review 2, Z03).
 */
export function devDependencyPinsStep(pkgJson: string, pins: readonly (readonly [name: string, version: string])[], packageDir = '.'): Extract<ApplyStep, { kind: 'integrate' }> | Conflict {
  const file = manifestPath(packageDir);
  let after = pkgJson;
  for (const [name, version] of pins) {
    if (name === NAME) return { path: file, reason: `${NAME} is pinned by its own step, not with the tools` };
    const pin = pinOne(after, name, version, file);
    if ('reason' in pin) return pin;
    after = pin.after;
  }
  return { kind: 'integrate', path: file, before: pkgJson, after, description: `Pin ${pins.map(([n, v]) => `${n} ${v}`).join(', ')} as dev dependencies in ${file}` };
}

// `text` with `devDependencies[name]` set to exactly `version` (see devDependencyStep), or the Conflict that refuses it.
// The messages name izzy-ds as "itself" when it pins itself.
function pinOne(text: string, name: string, version: string, file: string): { after: string; replaced?: string; created: boolean } | Conflict {
  const conflict = (reason: string): Conflict => ({ path: file, reason });
  const subject = name === NAME ? 'itself' : name;
  const read = readJsonSpans(text);
  if (!read.ok) {
    return conflict(
      read.reason === 'not-json'
        ? `${file} isn't valid JSON, so izzy-ds can't add ${subject} to it; fix the file, then run the command again`
        : read.reason === 'duplicate-key'
          ? `${file} repeats a key, which different tools read differently; remove the duplicate, then run the command again`
          : `${file} nests too deeply for izzy-ds to edit`,
    );
  }
  const root = read.tree;
  if (root.kind !== 'object') return conflict(`${file} isn't a JSON object, so izzy-ds can't add ${subject} to it`);
  const deps = root.members.find((m) => m.key === 'dependencies');
  if (deps?.value.kind === 'object' && deps.value.members.some((m) => m.key === name)) {
    return conflict(
      name === NAME
        ? `${NAME} is under dependencies in ${file}; izzy-ds is a dev dependency, so move it to devDependencies or remove it, then run the command again`
        : `${name} is under dependencies in ${file}; izzy-ds pins the tools it drives as dev dependencies, so move it to devDependencies or remove it, then run the command again`,
    );
  }
  const dev = root.members.find((m) => m.key === 'devDependencies');
  if (dev !== undefined && dev.value.kind !== 'object') return conflict(`devDependencies in ${file} isn't an object, so izzy-ds can't add ${subject} to it`);

  const pinned = JSON.stringify(version);
  const style = styleOf(text, root);
  let after: string;
  let replaced: string | undefined;
  if (dev === undefined) {
    after = addMember(text, root, 'devDependencies', (indent) => objectText(style, indent, [[name, pinned]]), style, root.members.length);
  } else {
    const obj = dev.value as ObjectSpan;
    const own = obj.members.find((m) => m.key === name);
    if (own !== undefined) {
      const current = own.value.kind === 'string' ? own.value.value : null;
      if (current === null || !EXACT.test(current)) {
        const shown = escapeControls(text.slice(own.value.start, own.value.end));
        return conflict(`devDependencies in ${file} has ${name} as ${shown}, which izzy-ds won't overwrite; set it to "${version}" or remove it, then run the command again`);
      }
      replaced = current;
      after = text.slice(0, own.value.start) + pinned + text.slice(own.value.end);
    } else {
      // npm keeps the list sorted, so a sorted list gets the entry in its place and any other list gets it at the end
      const keys = obj.members.map((m) => m.key);
      const sorted = keys.every((k, i) => i === 0 || keys[i - 1]! <= k);
      const before = sorted ? keys.findIndex((k) => k > name) : -1;
      after = addMember(text, obj, name, () => pinned, style, before === -1 ? obj.members.length : before);
    }
  }

  // Defensive: the result must be the same document as written (member order, number spellings) with only that entry
  // set. Anything else is a bug in the edit.
  if (!onlyThePin(text, after, name, version, dev === undefined)) {
    return conflict(`izzy-ds couldn't edit ${file} safely; add "${name}": "${version}" to devDependencies by hand`);
  }
  return { after, ...(replaced === undefined ? {} : { replaced }), created: dev === undefined };
}

// True when `after`, read as written, is `before` with `devDependencies[name]` set to `version` (and with a new
// `devDependencies` holding only it as the last member when `created`): with the pin taken out of both, the two are
// the same node by node (sameJsonNode), so a moved member or a respelled number (1.0, 1e3, a long integer) fails it.
function onlyThePin(before: string, after: string, name: string, version: string, created: boolean): boolean {
  const a = readJsonSource(before);
  const b = readJsonSource(after);
  if (!a.ok || !b.ok || a.tree.kind !== 'object' || b.tree.kind !== 'object') return false;
  const devOf = (members: [string, JsonNode][]) => members.find(([k]) => k === 'devDependencies')?.[1];
  const dev = devOf(b.tree.members);
  if (dev?.kind !== 'object') return false;
  const pins = dev.members.filter(([k]) => k === name);
  if (pins.length !== 1 || !sameJsonNode(pins[0]![1], { kind: 'string', value: version })) return false;
  const unpinned = (members: [string, JsonNode][]): [string, JsonNode][] =>
    members.map(([k, v]): [string, JsonNode] => (k === 'devDependencies' && v.kind === 'object' ? [k, { kind: 'object', members: v.members.filter(([dk]) => dk !== name) }] : [k, v]));
  let rest = b.tree.members;
  if (created) {
    const last = rest[rest.length - 1];
    if (last?.[0] !== 'devDependencies' || dev.members.length !== 1) return false;
    rest = rest.slice(0, -1);
  }
  return sameJsonNode({ kind: 'object', members: unpinned(a.tree.members) }, { kind: 'object', members: unpinned(rest) });
}

/**
 * The install that follows the edit: the package manager's own install, with its directory flag right after the binary
 * when the package root isn't the repo root (Task 3's allowlist accepts exactly these forms).
 */
export function installStep(pm: PackageManager, packageDir = '.'): Extract<ApplyStep, { kind: 'run' }> {
  const { install, dirFlag } = PM_COMMANDS[pm];
  return {
    kind: 'run',
    command: packageDir === '.' ? [...install] : [install[0]!, dirFlag, packageDir, ...install.slice(1)],
    description: 'Install the pinned dev dependencies',
  };
}
