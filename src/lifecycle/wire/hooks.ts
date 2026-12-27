import { lineIndent, readJsonSpans, type JsonSpan } from '../json.js';
import { IZZY_HOOK_MARKER, applyReversal, cutChild, isKitHookHandler } from '../plan/ownership.js';
import type { ApplyStep, Conflict, HookListing } from '../plan/types.js';

export type HookAgent = 'claude-code' | 'codex';

const EVENT = 'PostToolUse';
const TIMEOUT = 30;
const STATUS = 'izzy-ds edit-tier check';
const HOSTS: Record<HookAgent, string> = { 'claude-code': '.claude/settings.json', codex: '.codex/hooks.json' };
const MATCHERS: Record<HookAgent, string> = { 'claude-code': 'Edit|Write', codex: 'apply_patch|Edit|Write' };
const PROJECT_DIR = '${CLAUDE_PROJECT_DIR}';

const prefixOf = (packageDir: string): string => (packageDir === '.' ? '' : `${packageDir}/`);

// The Claude Code handler in exec form: `node` with the script path in args, so no shell is involved.
function claudeHandler(packageDir: string, source: 'project' | 'plugin'): Record<string, unknown> {
  return {
    type: 'command',
    command: 'node',
    args: [`${PROJECT_DIR}/${prefixOf(packageDir)}${IZZY_HOOK_MARKER}`, 'hook', '--agent', 'claude-code', '--source', source],
    timeout: TIMEOUT,
    statusMessage: STATUS,
  };
}

// The Codex handler: a POSIX command for macOS and Linux, and a Windows one that needs no shell.
function codexHandler(packageDir: string): Record<string, unknown> {
  const script = `${prefixOf(packageDir)}${IZZY_HOOK_MARKER}`;
  return {
    type: 'command',
    command: `F="$(git rev-parse --show-toplevel)/${script}"; [ ! -f "$F" ] || node "$F" hook --agent codex`,
    commandWindows: `node ${script} hook --agent codex`,
    timeout: TIMEOUT,
    statusMessage: STATUS,
  };
}

function handlerFor(agent: HookAgent, packageDir: string): Record<string, unknown> {
  return agent === 'claude-code' ? claudeHandler(packageDir, 'project') : codexHandler(packageDir);
}

// One matcher group holding one handler: keys `matcher` and `hooks` only, the shape isKitHookHandler recognises.
const groupFor = (agent: HookAgent, packageDir: string): Record<string, unknown> => ({ matcher: MATCHERS[agent], hooks: [handlerFor(agent, packageDir)] });

/** What the izzy-ds hook entry for `agent` is, for the plan's hooks section (`command` is what runs). */
export function izzyHookListing(agent: HookAgent, packageDir = '.'): HookListing {
  const handler = handlerFor(agent, packageDir);
  const command = agent === 'claude-code' ? ['node', ...(handler['args'] as string[])].join(' ') : (handler['command'] as string);
  return { agent, owner: 'izzy-ds', file: HOSTS[agent], event: EVENT, matcher: MATCHERS[agent], command, timeout: TIMEOUT };
}

/** The Claude Code plugin's hooks/hooks.json: the same entry with the plugin source. */
export function pluginHooksJson(): string {
  const doc = {
    description: 'izzy-ds edit-tier check for Swift and Kotlin files',
    hooks: { [EVENT]: [{ matcher: MATCHERS['claude-code'], hooks: [claudeHandler('.', 'plugin')] }] },
  };
  return JSON.stringify(doc, null, 2) + '\n';
}

const KIT_GROUP_KEYS = new Set(['matcher', 'hooks']);
const SLOT_BASE = 'izzy-ds-merge-slot';
// The strip runs one cut at a time over the whole text, so its cost is the cuts times the size: a file over this size, or
// holding more kit handlers than any real one does, is left to be merged by hand.
const MAX_TEXT = 1024 * 1024;
/** The most a hook host is read (readTextCapped); a host past it is passed on as TOO_LARGE. */
export const HOOK_HOST_MAX = MAX_TEXT;
/** A hook host past HOOK_HOST_MAX, never read whole: hookConfigStep lists it as a conflict. */
export const TOO_LARGE: unique symbol = Symbol('too large');
const MAX_KIT_HANDLERS = 64;

// How many kit handlers `value` holds anywhere, stopping once past the limit.
function countKitHandlers(value: unknown): number {
  let n = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0 && n <= MAX_KIT_HANDLERS) {
    const v = stack.pop();
    // one element at a time: spreading a whole list or object into push throws past V8's argument limit (PR #21 review)
    if (Array.isArray(v)) for (const e of v as unknown[]) stack.push(e);
    else if (typeof v === 'object' && v !== null) {
      if (isKitHookHandler(v)) n++;
      else for (const e of Object.values(v)) stack.push(e);
    }
  }
  return n;
}
const memberOf = (span: JsonSpan, key: string): JsonSpan | undefined => (span.kind === 'object' ? span.members.find((m) => m.key === key)?.value : undefined);
const parseAt = (text: string, span: JsonSpan): unknown => JSON.parse(text.slice(span.start, span.end)) as unknown;
const eolOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

// `value` as JSON text: compact for a one-line context, else 2-space JSON whose lines after the first sit at `indent`.
function render(value: unknown, multiline: boolean, indent: string, eol: string): string {
  return multiline ? JSON.stringify(value, null, 2).split('\n').join(eol + indent) : JSON.stringify(value);
}

type Child = (multiline: boolean, indent: string, eol: string) => string;

// `text` with a new last child in `container` (an array's element or an object's member), and nothing else changed.
// After the last child: `,` plus the whitespace that separates the last two children (for the only child, the whitespace
// before it). In an empty container: right after the opening bracket, with the container's own inside following, which
// is what json-hook-strip gives back.
function insertChild(text: string, container: JsonSpan, child: Child): string {
  const eol = eolOf(text);
  const kids =
    container.kind === 'object'
      ? container.members.map((m) => ({ start: m.start, end: m.value.end }))
      : container.kind === 'array'
        ? container.items.map((v) => ({ start: v.start, end: v.end }))
        : [];
  const open = container.start + 1;
  if (kids.length === 0) {
    const inside = text.slice(open, container.end - 1);
    if (/[\r\n]/.test(inside)) {
      const parent = lineIndent(text, container.start);
      const indent = parent + (parent.startsWith('\t') ? '\t' : '  ');
      return text.slice(0, open) + eol + indent + child(true, indent, eol) + text.slice(open);
    }
    return text.slice(0, open) + (inside === '' ? '' : ' ') + child(false, '', eol) + text.slice(open);
  }
  const last = kids[kids.length - 1]!;
  const prev = kids[kids.length - 2];
  const gap = prev ? text.slice(prev.end, last.start) : text.slice(open, last.start);
  const white = prev ? gap.slice(gap.indexOf(',') + 1) : gap;
  const multiline = /[\r\n]/.test(text.slice(container.start, container.end));
  return text.slice(0, last.end) + ',' + white + child(multiline, lineIndent(text, last.start), eol) + text.slice(last.end);
}

const memberChild =
  (key: string, value: unknown): Child =>
  (multiline, indent, eol) =>
    `${JSON.stringify(key)}: ${render(value, multiline, indent, eol)}`;
const valueChild =
  (value: unknown): Child =>
  (multiline, indent, eol) =>
    render(value, multiline, indent, eol);

// A matcher group of izzy-ds handlers only (keys `matcher` and `hooks`), the first one in the event list.
function findKitGroup(text: string, list: JsonSpan | undefined): JsonSpan | null {
  if (list?.kind !== 'array') return null;
  for (const item of list.items) {
    if (item.kind !== 'object' || !item.members.every((m) => KIT_GROUP_KEYS.has(m.key))) continue;
    const handlers = memberOf(item, 'hooks');
    if (handlers?.kind === 'array' && handlers.items.length > 0 && handlers.items.every((h) => isKitHookHandler(parseAt(text, h)))) return item;
  }
  return null;
}

const eventList = (root: JsonSpan): JsonSpan | undefined => {
  const hooks = memberOf(root, 'hooks');
  return hooks === undefined ? undefined : memberOf(hooks, EVENT);
};

// Each refusal names the change that lets the next run merge (PR #21 review): adding the entry by hand would leave the
// file as it is, and the next run would refuse it again.
const invalid = (path: string, reason: string, wayOut: string): Conflict => ({ path, reason: `${reason}; ${wayOut}, then run the command again` });
// a merge step that failed its own check: a bug, not the team's file, so the entry is the developer's to add
const failed = (path: string): Conflict => ({ path, reason: 'cannot merge this file; add the izzy-ds hook entry by hand' });

// What runs, of a kit handler: the part of a hook group the kit owns once a repo is set up.
const commandOf = (agent: HookAgent, h: Record<string, unknown>): string =>
  (agent === 'claude-code' ? ['command', 'args'] : ['command', 'commandWindows']).map((k) => `${JSON.stringify(k)}: ${JSON.stringify(h[k])}`).join(', ');

const objectOf = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

// Whether `h` runs the kit's command, current or stale (another packageDir), whatever else the team set on it: what an
// update takes for the kit's handler, so it never adds a second one (review 2 V02). Removal stays strict
// (isKitHookHandler). Codex has two commands; either one being the kit's is enough.
function runsKitCommand(agent: HookAgent, h: Record<string, unknown>): boolean {
  const isScript = (path: unknown, root: string) => typeof path === 'string' && path.startsWith(root) && path.endsWith(IZZY_HOOK_MARKER);
  if (agent === 'claude-code') {
    const args = h['args'];
    const tail = ['hook', '--agent', 'claude-code', '--source', 'project'];
    return h['command'] === 'node' && Array.isArray(args) && args.length === tail.length + 1 && isScript(args[0], `${PROJECT_DIR}/`) && tail.every((a, i) => args[i + 1] === a);
  }
  const between = (v: unknown, head: string, end: string) => typeof v === 'string' && v.startsWith(head) && v.includes(`${IZZY_HOOK_MARKER}${end}`) && v.endsWith(end);
  return (
    between(h['command'], 'F="$(git rev-parse --show-toplevel)/', '"; [ ! -f "$F" ] || node "$F" hook --agent codex') ||
    between(h['commandWindows'], 'node ', ' hook --agent codex')
  );
}

// The host's izzy-ds handlers of `agent`: whether every one runs the planned command, whether every one is in the exact
// shape the kit writes (a merge replaces only that), and what the team changed around them (the group's matcher, event,
// other keys and handlers; the handler's other fields). Null when there is none.
function kitHandlersOn(agent: HookAgent, doc: unknown, packageDir: string): { current: boolean; exact: boolean; changed: string[] } | null {
  const planned = handlerFor(agent, packageDir);
  const commandKeys = agent === 'claude-code' ? ['command', 'args'] : ['command', 'commandWindows'];
  const changed = new Set<string>();
  let found = false;
  let current = true;
  let exact = true;
  for (const [event, list] of Object.entries(objectOf(objectOf(doc)['hooks']))) {
    for (const entry of Array.isArray(list) ? (list as unknown[]) : []) {
      const group = objectOf(entry);
      const bare = runsKitCommand(agent, group);
      const handlers = bare ? [entry] : Array.isArray(group['hooks']) ? (group['hooks'] as unknown[]) : [];
      const mine = handlers.map(objectOf).filter((h) => runsKitCommand(agent, h));
      if (mine.length === 0) continue;
      found = true;
      if (event !== EVENT) changed.add('event');
      if (bare || group['matcher'] !== MATCHERS[agent]) changed.add('matcher');
      if (!bare) for (const k of Object.keys(group)) if (!KIT_GROUP_KEYS.has(k)) changed.add(JSON.stringify(k));
      if (mine.length < handlers.length) changed.add('its other handlers');
      for (const h of mine) {
        if (commandOf(agent, h) !== commandOf(agent, planned)) current = false;
        if (!isKitHookHandler(h)) exact = false;
        for (const k of new Set([...Object.keys(planned), ...Object.keys(h)])) {
          if (!commandKeys.includes(k) && JSON.stringify(h[k]) !== JSON.stringify(planned[k])) changed.add(k);
        }
      }
    }
  }
  return found ? { current, exact, changed: [...changed] } : null;
}

// `text` with one of the kit's exact groups where it holds copies of it (issue #77, V03: each copy runs the check again), or
// `text` itself. A group that differs in a field of the team's is no copy. Whole copies go first, the last one at a time,
// then a handler repeated inside the group that is left; every other byte stays.
function withoutCopies(agent: HookAgent, text: string, packageDir: string): string {
  for (let out = text; ; ) {
    const read = readJsonSpans(out);
    const list = read.ok ? eventList(read.tree) : undefined;
    if (list?.kind !== 'array') return out;
    const copies = list.items.flatMap((g, index) => {
      const on = kitHandlersOn(agent, { hooks: { [EVENT]: [parseAt(out, g)] } }, packageDir);
      return on !== null && on.current && on.exact && on.changed.length === 0 ? [index] : [];
    });
    const handlers = copies.length === 1 ? memberOf(list.items[copies[0]!]!, 'hooks') : undefined;
    if (copies.length > 1) out = cutChild(out, { container: list, index: copies.at(-1)! });
    else if (handlers?.kind === 'array' && handlers.items.length > 1) out = cutChild(out, { container: handlers, index: handlers.items.length - 1 });
    else return out;
  }
}

/**
 * What `by`, a run over a repo already set up (update; setup's re-run, issue #75), does with a hook host (review 1 U02,
 * review 2 V02). The command is the kit's; every other field of an izzy-ds hook group or handler the team set is theirs.
 * With no izzy-ds handler the group is merged in, as at a first setup. A planned command already there leaves the group
 * alone, a different one is replaced only where the rest is the kit's default, and otherwise the note names the command
 * to set by hand. Exact copies of the kit's group are collapsed to one; `removal` says the step does only that, and so
 * installs no hook.
 */
export function updateHookStep(agent: HookAgent, current: string | null | typeof TOO_LARGE, packageDir = '.', by: 'update' | 'init' | 'adopt' = 'update'): { made?: ApplyStep | Conflict; note?: string; removal?: true } {
  const made = hookConfigStep(agent, current, packageDir);
  // a host that can't be merged is the same conflict as at setup; a step means `current` is JSON this can read
  if (!('kind' in made) || typeof current !== 'string') return { made };
  const on = kitHandlersOn(agent, JSON.parse(current), packageDir);
  if (on === null) return { made };
  const kept = `${HOSTS[agent]}: the izzy-ds hook is kept ${on.changed.length === 0 ? 'as it is' : `as the team set it (${on.changed.join(', ')})`}`;
  if (!on.current && on.changed.length === 0 && on.exact) return { made };
  const after = withoutCopies(agent, current, packageDir);
  const once: { made?: ApplyStep; removal?: true } =
    after === current
      ? {}
      : { removal: true, made: { kind: 'integrate', path: HOSTS[agent], before: current, after, description: `remove the repeated izzy-ds hook from ${HOSTS[agent]}`, reverse: { kind: 'json-hook-strip', marker: IZZY_HOOK_MARKER, created: [] } } };
  if (on.current) return on.changed.length === 0 ? once : { ...once, note: kept };
  return { ...once, note: `${kept}, so ${by} doesn't change its command; set it by hand to ${commandOf(agent, handlerFor(agent, packageDir))}` };
}

/**
 * What `izzy-ds doctor` reports for a hook host that exists (review 1 D06), from the recognition update uses
 * (hookConfigStep's checks, kitHandlersOn's reading of the handlers):
 * - `unmergeable`: a host update can't merge into (not an object, invalid JSON, too large…), with why and its way out;
 * - `missing`: no izzy-ds handler; update merges it in;
 * - `wrong-event`: an izzy-ds handler under another event than PostToolUse, which update keeps as the team set it;
 * - `stale`: a handler running another command (another package folder); `updateFixes` when update replaces it (the rest
 *   is the kit's default), else `command` is what to set by hand;
 * - `ok`: the planned command under PostToolUse, `changed` naming what the team set around it.
 */
export type KitHookState =
  | { kind: 'unmergeable'; why: string }
  | { kind: 'missing' }
  | { kind: 'wrong-event' }
  | { kind: 'stale'; updateFixes: boolean; command: string }
  | { kind: 'ok'; changed: string[] };
export function kitHookState(agent: HookAgent, current: string | typeof TOO_LARGE, packageDir = '.'): KitHookState {
  const made = hookConfigStep(agent, current, packageDir);
  if (!('kind' in made)) return { kind: 'unmergeable', why: made.reason.replace(/, then run the command again$/, '') };
  if (typeof current !== 'string') return { kind: 'missing' };
  const on = kitHandlersOn(agent, JSON.parse(current), packageDir);
  if (on === null) return { kind: 'missing' };
  if (on.changed.includes('event')) return { kind: 'wrong-event' };
  if (!on.current) return { kind: 'stale', updateFixes: on.changed.length === 0 && on.exact, command: commandOf(agent, handlerFor(agent, packageDir)) };
  return { kind: 'ok', changed: on.changed };
}

/**
 * Merges the izzy-ds hook group into `current` (the host's text, or null when absent) as a surgical text edit that
 * json-hook-strip removes exactly: every byte outside the edit stays as the team wrote it.
 */
export function hookConfigStep(agent: HookAgent, current: string | null | typeof TOO_LARGE, packageDir = '.'): ApplyStep | Conflict {
  const path = HOSTS[agent];
  const group = groupFor(agent, packageDir);
  if (!(group['hooks'] as unknown[]).every((h) => isKitHookHandler(h))) {
    return { path, reason: `cannot write a hook entry for packageDir ${JSON.stringify(packageDir)}: its script path would not be recognised as izzy-ds's` };
  }
  const reverse = (created: string[][]) => ({ kind: 'json-hook-strip' as const, marker: IZZY_HOOK_MARKER, created });
  const step = (before: string, after: string, created: string[][]): ApplyStep => ({
    kind: 'integrate',
    path,
    before,
    after,
    description: `add the izzy-ds edit-tier hook to ${path}`,
    reverse: reverse(created),
  });
  if (current === null) {
    return step('', JSON.stringify({ hooks: { [EVENT]: [group] } }, null, 2) + '\n', [['hooks'], ['hooks', EVENT]]);
  }
  // the cap comes before the scan it bounds (PR #21 review); the caller reads the host through readTextCapped, so a file
  // past it is never read whole either (TOO_LARGE)
  if (current === TOO_LARGE || current.length > MAX_TEXT) return invalid(path, 'cannot merge a file larger than 1 MiB', 'make it smaller than 1 MiB');
  const read = readJsonSpans(current);
  if (!read.ok) {
    if (read.reason === 'not-json') return invalid(path, 'cannot merge a commented or invalid JSON file', 'make it valid JSON without comments');
    if (read.reason === 'duplicate-key') return invalid(path, 'cannot merge a JSON file that repeats a key', 'remove the repeated key');
    return invalid(path, 'cannot merge a JSON file nested this deep', 'nest it less deeply');
  }
  if (countKitHandlers(JSON.parse(current)) > MAX_KIT_HANDLERS) return invalid(path, `cannot merge a file holding more than ${MAX_KIT_HANDLERS} izzy-ds hook entries`, 'remove the repeated izzy-ds entries');
  const hooksAt = memberOf(read.tree, 'hooks');
  if (read.tree.kind !== 'object') return invalid(path, 'cannot merge a file whose top level is not an object', 'make it a JSON object');
  if (hooksAt !== undefined && hooksAt.kind !== 'object') return invalid(path, 'cannot merge a file whose "hooks" is not an object', 'make "hooks" an object');
  const listAt = eventList(read.tree);
  if (listAt !== undefined && listAt.kind !== 'array') return invalid(path, `cannot merge a file whose "hooks.${EVENT}" is not a list`, `make "hooks.${EVENT}" a list`);

  // An existing izzy-ds group in the event list is replaced where it stands. Every other izzy-ds handler goes the way
  // the strip removes it, with the group held out of that by a placeholder.
  // The placeholder is only needed, and only allocated, when a group is replaced: the first of `izzy-ds-merge-slot`,
  // `-1`, `-2`, ... that no string element of the event list decodes to (the slot is looked for there by its decoded
  // value, so a team string spelled with a JSON escape can't be taken for it), found in one pass (PR #21 review).
  const target = findKitGroup(current, listAt);
  let slotValue: string | null = null;
  let text = current;
  if (target !== null) {
    const taken = new Set(listAt?.kind === 'array' ? listAt.items.flatMap((i) => (i.kind === 'string' ? [i.value] : [])) : []);
    slotValue = SLOT_BASE;
    for (let n = 1; taken.has(slotValue); n++) slotValue = `${SLOT_BASE}-${n}`;
    text = current.slice(0, target.start) + JSON.stringify(slotValue) + current.slice(target.end);
  }
  const stripped = applyReversal(text, reverse([]));
  if (stripped === null) return failed(path);
  text = stripped;
  const tree = readJsonSpans(text);
  if (!tree.ok) return failed(path);
  if (target !== null) {
    const slot = eventList(tree.tree);
    const at = slot?.kind === 'array' ? slot.items.find((i) => i.kind === 'string' && i.value === slotValue) : undefined;
    if (at === undefined) return failed(path);
    const old = parseAt(current, target);
    const oldText = current.slice(target.start, target.end);
    const same = JSON.stringify(old) === JSON.stringify(group);
    const fresh = same ? oldText : render(group, /[\r\n]/.test(oldText), lineIndent(text, at.start), eolOf(text));
    return step(current, text.slice(0, at.start) + fresh + text.slice(at.end), []);
  }
  const root = tree.tree;
  const hooks = memberOf(root, 'hooks');
  const list = eventList(root);
  if (list?.kind === 'array') return step(current, insertChild(text, list, valueChild(group)), []);
  if (hooks?.kind === 'object') return step(current, insertChild(text, hooks, memberChild(EVENT, [group])), [['hooks', EVENT]]);
  return step(current, insertChild(text, root, memberChild('hooks', { [EVENT]: [group] })), [['hooks'], ['hooks', EVENT]]);
}
