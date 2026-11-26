// The pinned `izzy-ds` dev dependency (Plan 3 Task 4): a journaled integrate edit of `<packageDir>/package.json`, and
// the install that follows it. The edit is a surgical text edit: only the inserted or replaced member changes, so every
// other byte stays (indent, line endings, number spellings such as 1.0 or 1e3, the order of integer-like keys).
import { prettyJson, readJsonSpans, type JsonSpan } from '../json.js';
import { PM_COMMANDS } from '../plan/run.js';
import type { PackageManager } from '../../core/seams.js';
import type { ApplyStep, Conflict } from '../plan/types.js';

type ObjectSpan = Extract<JsonSpan, { kind: 'object' }>;
type Member = ObjectSpan['members'][number];

const NAME = 'izzy-ds';

/** `<packageDir>/package.json`, or `package.json` for the repo root. */
const manifestPath = (packageDir: string) => (packageDir === '.' ? 'package.json' : `${packageDir}/package.json`);

// The end of the key's string literal: the one after its closing quote.
function keyEnd(text: string, m: Member): number {
  let i = m.start + 1;
  while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
  return i + 1;
}

// The whitespace right before a member (after the `{` or the comma that precedes it).
function leadOf(text: string, m: Member): string {
  let i = m.start;
  while (i > 0 && ' \t\r\n'.includes(text[i - 1]!)) i--;
  return text.slice(i, m.start);
}

// Everything after the last line break in `ws`: the indent of the line it leads onto.
const indentOf = (ws: string) => ws.slice(ws.lastIndexOf('\n') + 1);

interface Style {
  eol: string;
  unit: string; // one level of indent
  colon: string; // `: ` or `:`
  multiline: boolean;
}

function styleOf(text: string, root: ObjectSpan): Style {
  const first = root.members[0];
  return {
    eol: text.includes('\r\n') ? '\r\n' : '\n',
    unit: first !== undefined && indentOf(leadOf(text, first)) !== '' ? indentOf(leadOf(text, first)) : '  ',
    colon: first === undefined || /:[ \t\r\n]/.test(text.slice(keyEnd(text, first), first.value.start)) ? ': ' : ':',
    // a file with no line break is written on one line; an empty `{}` has nothing to copy, so it gets the usual layout
    multiline: first === undefined || text.includes('\n'),
  };
}

// `{ "key": <value> }` as the file lays objects out, for an object whose line starts with `indent`.
function objectText(style: Style, indent: string, members: [string, string][]): string {
  const body = members.map(([k, v]) => `${JSON.stringify(k)}${style.colon}${v}`);
  if (!style.multiline) return style.colon === ': ' ? `{ ${body.join(', ')} }` : `{${body.join(',')}}`;
  const inner = indent + style.unit;
  return `{${style.eol}${body.map((b) => inner + b).join(`,${style.eol}`)}${style.eol}${indent}}`;
}

// The line `at` sits on starts with this much whitespace.
function lineIndent(text: string, at: number): string {
  const start = text.lastIndexOf('\n', at - 1) + 1;
  return /^[ \t]*/.exec(text.slice(start, at))![0];
}

// `text` with `"key": valueText` added to `obj` before member `index` (the end when `index` is the member count).
function addMember(text: string, obj: ObjectSpan, key: string, valueText: (indent: string) => string, style: Style, index: number): string {
  if (obj.members.length === 0) {
    return text.slice(0, obj.start) + objectText(style, lineIndent(text, obj.start), [[key, valueText(lineIndent(text, obj.start) + style.unit)]]) + text.slice(obj.end);
  }
  const at = obj.members[index];
  const lead = leadOf(text, at ?? obj.members[obj.members.length - 1]!);
  const member = `${JSON.stringify(key)}${style.colon}${valueText(indentOf(lead))}`;
  return at === undefined ? text.slice(0, obj.members[obj.members.length - 1]!.value.end) + `,${lead}${member}` + text.slice(obj.members[obj.members.length - 1]!.value.end) : text.slice(0, at.start) + `${member},${lead}` + text.slice(at.start);
}

/**
 * The step that pins `izzy-ds` at exactly `version` under `devDependencies` of `<packageDir>/package.json`
 * (`pkgJson` is that file's text; a lockfile always exists, so the file does too): an `integrate` whose `after` is
 * `pkgJson` with only that member added or its value replaced, and a `json-unset` reverse. A Conflict, which the planner
 * puts in `plan.conflicts`, when the text isn't JSON as written (invalid, a duplicate key, nested too deep, not an
 * object), when `izzy-ds` is under `dependencies`, or when `devDependencies` isn't an object.
 */
export function devDependencyStep(pkgJson: string, version: string, packageDir = '.'): ApplyStep | Conflict {
  const file = manifestPath(packageDir);
  const conflict = (reason: string): Conflict => ({ path: file, reason });
  const read = readJsonSpans(pkgJson);
  if (!read.ok) {
    return conflict(
      read.reason === 'not-json'
        ? `${file} isn't valid JSON, so izzy-ds can't add itself to it; fix the file, then run the command again`
        : read.reason === 'duplicate-key'
          ? `${file} repeats a key, which different tools read differently; remove the duplicate, then run the command again`
          : `${file} nests too deeply for izzy-ds to edit`,
    );
  }
  const root = read.tree;
  if (root.kind !== 'object') return conflict(`${file} isn't a JSON object, so izzy-ds can't add itself to it`);
  const deps = root.members.find((m) => m.key === 'dependencies');
  if (deps?.value.kind === 'object' && deps.value.members.some((m) => m.key === NAME)) {
    return conflict(`${NAME} is under dependencies in ${file}; izzy-ds is a dev dependency, so move it to devDependencies or remove it, then run the command again`);
  }
  const dev = root.members.find((m) => m.key === 'devDependencies');
  if (dev !== undefined && dev.value.kind !== 'object') return conflict(`devDependencies in ${file} isn't an object, so izzy-ds can't add itself to it`);

  const pinned = JSON.stringify(version);
  const style = styleOf(pkgJson, root);
  let after: string;
  if (dev === undefined) {
    after = addMember(pkgJson, root, 'devDependencies', (indent) => objectText(style, indent, [[NAME, pinned]]), style, root.members.length);
  } else {
    const obj = dev.value as ObjectSpan;
    const own = obj.members.find((m) => m.key === NAME);
    if (own !== undefined) {
      after = pkgJson.slice(0, own.value.start) + pinned + pkgJson.slice(own.value.end);
    } else {
      // npm keeps the list sorted, so a sorted list gets the entry in its place and any other list gets it at the end
      const keys = obj.members.map((m) => m.key);
      const sorted = keys.every((k, i) => i === 0 || keys[i - 1]! <= k);
      const before = sorted ? keys.findIndex((k) => k > NAME) : -1;
      after = addMember(pkgJson, obj, NAME, () => pinned, style, before === -1 ? obj.members.length : before);
    }
  }

  // Defensive: the result must be the same document with only that entry added. Anything else is a bug in the edit.
  const doc = JSON.parse(pkgJson) as Record<string, unknown>;
  const devs = Object.hasOwn(doc, 'devDependencies') ? (doc.devDependencies as Record<string, unknown>) : ((doc.devDependencies = {}) as Record<string, unknown>);
  devs[NAME] = version;
  let edited: unknown;
  try {
    edited = JSON.parse(after);
  } catch {
    edited = undefined;
  }
  if (edited === undefined || prettyJson(edited) !== prettyJson(doc)) return conflict(`izzy-ds couldn't edit ${file} safely; add "${NAME}": "${version}" to devDependencies by hand`);

  return {
    kind: 'integrate',
    path: file,
    before: pkgJson,
    after,
    description: `Pin ${NAME} ${version} as a dev dependency in ${file}`,
    reverse: { kind: 'json-unset', pointer: ['devDependencies', NAME], value: version },
  };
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
