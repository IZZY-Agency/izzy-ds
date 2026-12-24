// What a tool printed, before izzy-ds stores it in a unit's detail or a finding's message: the report holds both, and the
// installed CI workflow uploads it. Cleaning comes before any cut to a bound, so that no cut leaves a part of a path or
// of a secret that the cleaning would no longer know.
import path from 'node:path';
import type { CheckUnitResult } from '../../core/types.js';

/** What is this machine's and this user's own: the checkout (as given and as resolved), the home folder, the names. */
export interface Own {
  roots: string[];
  home: string | undefined;
  users: string[];
}

export function ownOf(roots: string[], env: { HOME?: string | undefined; USER?: string | undefined }): Own {
  const home = env.HOME;
  const users = [home === undefined ? '' : path.basename(home), env.USER ?? ''].filter((n) => n !== '' && n !== '/');
  return { roots, home, users: [...new Set(users)] };
}

// A line that sets a variable, as Xcode's script phases print their whole environment: `export NAME\=value` and
// `setenv NAME value`. The value can be a secret of the CI job, so the line goes whole.
const SETTING = /^\s*(?:export [A-Za-z_][^\s=\\]*\\?=|setenv [A-Za-z_]\S*(?:\s|$))/;
export const setsVariable = (line: string): boolean => SETTING.test(line);

// From `://` and not from the scheme, and never past a `/`: one read of a line, however many URLs it starts.
const USERINFO = /:\/\/[^/\s"'`<>]*@/g;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The ways a path is spelt in what tools print: as it is, escaped for a shell, and inside a file URL.
const spellings = (p: string) => [...new Set([p, p.replace(/[^\p{L}\p{N}_\-./]/gu, '\\$&'), encodeURI(p)])];
// Where a path, or a name in one, ends without a slash: only before what no file's name holds in a line of output (the
// end, white space, a quote, a list's mark, a closing bracket), so `app+demo` and `runner~1` stay whole. A full stop, `!`
// and `?` end it only as the end of a sentence, with nothing of a name after them.
const ENDS = '$|[\\s"\'`:,;)\\]}>|\\u2018\\u2019\\u201C\\u201D]';
const NAME_END = `(?=${ENDS}|[.!?](?=${ENDS}))`;
// What ends a path in a line of output, so that the next `/` starts another one.
const BETWEEN = /[\s"'`=:,;()[\]{}<>|]/;

// Whether a path found at `at` is the end of a longer one (`/copy` before it), which is someone else's path. Read back to
// the character that would end the path before: a `/` with a name after it means the path goes on.
function insideLonger(text: string, at: number): boolean {
  let from = at;
  while (from > 0 && text[from - 1] !== '/' && !BETWEEN.test(text[from - 1]!)) from -= 1;
  return from < at && text[from - 1] === '/';
}

function cutPaths(text: string, own: Own): string {
  const folders = [
    ...own.roots.map((p) => ({ p, inside: '', itself: '.' })),
    ...(own.home === undefined ? [] : [{ p: own.home, inside: '~/', itself: '~' }]),
  ];
  const cuts = folders
    .map((f) => ({ ...f, p: f.p.replace(/\/+$/, '') })) // the root folder itself names nothing of anyone's
    .filter((f) => f.p !== '')
    .flatMap((f) => spellings(f.p).map((p) => ({ ...f, p })))
    .sort((a, b) => b.p.length - a.p.length);
  let out = text;
  for (const { p, inside, itself } of cuts) {
    if (!out.includes(p)) continue;
    out = out.replace(new RegExp(`${escapeRe(p)}(?:/|${NAME_END})`, 'gu'), (found, at: number, all: string) => (
      insideLonger(all, at) ? found : found.length > p.length ? inside : itself));
  }
  for (const user of own.users) {
    if (out.includes(user)) out = out.replace(new RegExp(`(?<=/)${escapeRe(user)}(?:(?=/)|${NAME_END})`, 'gu'), '<user>');
  }
  return out;
}

export function clean(text: string, own: Own): string {
  const kept = text.split('\n').filter((l) => !setsVariable(l)).join('\n');
  return cutPaths(kept.replace(USERINFO, '://'), own);
}

const startsInside = (byte: number) => (byte & 0xc0) === 0x80; // a UTF-8 byte that is not a character's first

/** The last `bytes` of a text, whole characters only, marked where something was cut. */
export function clipStart(text: string, bytes: number): string {
  const all = Buffer.from(text);
  if (all.length <= bytes) return text;
  let from = all.length - bytes;
  while (from < all.length && startsInside(all[from]!)) from += 1;
  return `…${all.subarray(from).toString()}`;
}

/** The first `bytes` of a text, whole characters only, marked where something was cut. */
export function clipEnd(text: string, bytes: number): string {
  const all = Buffer.from(text);
  if (all.length <= bytes) return text;
  let to = bytes;
  while (to > 0 && startsInside(all[to]!)) to -= 1;
  return `${all.subarray(0, to).toString()}…`;
}

const FAILURE_BYTES = 2000;

/** One failure's text, of a test run or a tool: cleaned, then bounded. */
export const failureText = (text: string, own: Own): string => clipEnd(clean(text, own), FAILURE_BYTES);

/** A stage's units with every detail and finding's message cleaned: nothing of a tool's reaches the report uncleaned. */
export const cleanResults = (results: CheckUnitResult[], own: Own): CheckUnitResult[] => results.map((r) => ({
  ...r,
  ...(r.detail === undefined ? {} : { detail: clean(r.detail, own) }),
  findings: r.findings.map((f) => ({ ...f, message: clean(f.message, own) })),
}));
