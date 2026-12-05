import { describe, expect, it } from 'vitest';
import { IZZY_HOOK_MARKER, applyReversal, isKitHookHandler } from '../../src/lifecycle/plan/ownership.js';
import { hookConfigStep, izzyHookListing, pluginHooksJson, TOO_LARGE } from '../../src/lifecycle/wire/hooks.js';
import type { ApplyStep, Conflict } from '../../src/lifecycle/plan/types.js';
import { measured } from '../helpers/cpu.js';

// Every file text below is a test input.
type Merge = Extract<ApplyStep, { kind: 'integrate' }>;
function merged(agent: 'claude-code' | 'codex', current: string | null, packageDir?: string): Merge {
  const r = hookConfigStep(agent, current, packageDir);
  if (!('kind' in r)) throw new Error(`conflict: ${r.reason}`);
  if (r.kind !== 'integrate') throw new Error(`unexpected step ${r.kind}`);
  return r;
}
const isConflict = (r: ApplyStep | Conflict): r is Conflict => !('kind' in r);
const kitHandlers = (text: string): unknown[] => {
  const doc = JSON.parse(text) as { hooks?: Record<string, { hooks?: unknown[] }[]> };
  return Object.values(doc.hooks ?? {}).flatMap((groups) => groups.flatMap((g) => (g.hooks ?? []).filter(isKitHookHandler)));
};

const CLAUDE_ARGS = ['${CLAUDE_PROJECT_DIR}/node_modules/izzy-ds/dist/cli/index.js', 'hook', '--agent', 'claude-code', '--source', 'project'];
const CLAUDE_GROUP = {
  matcher: 'Edit|Write',
  hooks: [{ type: 'command', command: 'node', args: CLAUDE_ARGS, timeout: 30, statusMessage: 'izzy-ds edit-tier check' }],
};
const CODEX_COMMAND = 'F="$(git rev-parse --show-toplevel)/node_modules/izzy-ds/dist/cli/index.js"; [ ! -f "$F" ] || node "$F" hook --agent codex';

describe('hookConfigStep (claude-code)', () => {
  const settings = JSON.stringify(
    {
      permissions: { allow: ['Bash(npm test)'] },
      hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo done' }] }] },
    },
    null,
    2,
  );
  it('adds exactly one izzy-ds group beside the team keys and groups, and merging again changes nothing', () => {
    const step = merged('claude-code', settings);
    expect(step.path).toBe('.claude/settings.json');
    expect(step.before).toBe(settings);
    const after = JSON.parse(step.after) as { permissions: unknown; hooks: { PostToolUse: unknown[] } };
    expect(after.permissions).toEqual({ allow: ['Bash(npm test)'] });
    expect(after.hooks.PostToolUse).toEqual([{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo done' }] }, CLAUDE_GROUP]);
    expect(kitHandlers(step.after)).toHaveLength(1);
    const again = merged('claude-code', step.after);
    expect(again.after).toBe(again.before);
  });
  it('writes the exec-form entry: no shell syntax, no npx, no @latest', () => {
    const step = merged('claude-code', null);
    expect(step.before).toBe('');
    expect(step.after).toBe(JSON.stringify({ hooks: { PostToolUse: [CLAUDE_GROUP] } }, null, 2) + '\n');
    const handler = CLAUDE_GROUP.hooks[0]!;
    expect(handler.command).toBe('node');
    expect(step.after).not.toMatch(/npx|@latest/);
    expect(step.reverse).toEqual({ kind: 'json-hook-strip', marker: IZZY_HOOK_MARKER, created: [['hooks'], ['hooks', 'PostToolUse']] });
    expect(isKitHookHandler(handler)).toBe(true);
  });
  it('uses the package directory in the script path', () => {
    const step = merged('claude-code', null, 'web');
    const args = (JSON.parse(step.after) as { hooks: { PostToolUse: { hooks: { args: string[] }[] }[] } }).hooks.PostToolUse[0]!.hooks[0]!.args;
    expect(args[0]).toBe('${CLAUDE_PROJECT_DIR}/web/node_modules/izzy-ds/dist/cli/index.js');
    expect(kitHandlers(step.after)).toHaveLength(1);
  });
  it('replaces an existing izzy-ds entry whose marker sits only in args, without duplicating it', () => {
    const old = JSON.stringify({
      hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'node', args: [CLAUDE_ARGS[0], 'hook', '--agent', 'claude-code', '--source', 'project'], timeout: 10 }] }] },
    });
    const step = merged('claude-code', old);
    expect(kitHandlers(step.after)).toHaveLength(1);
    expect(JSON.parse(step.after)).toEqual({ hooks: { PostToolUse: [CLAUDE_GROUP] } });
    expect(step.reverse).toEqual({ kind: 'json-hook-strip', marker: IZZY_HOOK_MARKER, created: [] });
  });
  it('replaces the group in place and cuts any other izzy-ds handler', () => {
    const team = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo done' }] };
    const stale = { type: 'command', command: 'node', args: [CLAUDE_ARGS[0], 'hook', '--agent', 'claude-code', '--source', 'project'] };
    const text = JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'X', hooks: [stale] }, team, { matcher: 'Y', hooks: [stale] }], Stop: [{ hooks: [stale, { type: 'command', command: 'true' }] }] } });
    const step = merged('claude-code', text);
    const doc = JSON.parse(step.after) as { hooks: { PostToolUse: unknown[]; Stop: unknown[] } };
    expect(doc.hooks.PostToolUse).toEqual([CLAUDE_GROUP, team]);
    expect(doc.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: 'true' }] }]);
    expect(kitHandlers(step.after)).toHaveLength(1);
  });
  it('leaves a handler that only mentions the marker to the team', () => {
    const team = { type: 'command', command: `echo ${IZZY_HOOK_MARKER}` };
    const text = JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [team] }] } });
    const step = merged('claude-code', text);
    expect(JSON.parse(step.after)).toEqual({ hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [team] }, CLAUDE_GROUP] } });
  });
});

describe('hookConfigStep (codex)', () => {
  it('writes the POSIX command and a shell-free Windows command', () => {
    const step = merged('codex', null);
    expect(step.path).toBe('.codex/hooks.json');
    const group = (JSON.parse(step.after) as { hooks: { PostToolUse: { matcher: string; hooks: Record<string, unknown>[] }[] } }).hooks.PostToolUse[0]!;
    expect(group.matcher).toBe('apply_patch|Edit|Write');
    expect(group.hooks[0]).toEqual({
      type: 'command',
      command: CODEX_COMMAND,
      commandWindows: 'node node_modules/izzy-ds/dist/cli/index.js hook --agent codex',
      timeout: 30,
      statusMessage: 'izzy-ds edit-tier check',
    });
    expect(step.after).not.toMatch(/npx|@latest/);
    expect(isKitHookHandler(group.hooks[0])).toBe(true);
  });
  it('uses the package directory in both commands', () => {
    const step = merged('codex', null, 'web');
    const handler = (JSON.parse(step.after) as { hooks: { PostToolUse: { hooks: Record<string, string>[] }[] } }).hooks.PostToolUse[0]!.hooks[0]!;
    expect(handler['commandWindows']).toBe('node web/node_modules/izzy-ds/dist/cli/index.js hook --agent codex');
    expect(handler['command']).toContain('$(git rev-parse --show-toplevel)/web/node_modules/izzy-ds/dist/cli/index.js');
    expect(isKitHookHandler(handler)).toBe(true);
  });
  it('keeps the entries impeccable wrote', () => {
    // a test input shaped like the entries `impeccable install` writes
    const impeccable = { matcher: 'apply_patch|Edit|Write', hooks: [{ type: 'command', command: 'npx impeccable@4.7.0 detect --json', timeout: 20 }] };
    const text = JSON.stringify({ hooks: { PostToolUse: [impeccable] } }, null, 2) + '\n';
    const step = merged('codex', text);
    const groups = (JSON.parse(step.after) as { hooks: { PostToolUse: unknown[] } }).hooks.PostToolUse;
    expect(groups[0]).toEqual(impeccable);
    expect(groups).toHaveLength(2);
  });
});

describe('hookConfigStep conflicts', () => {
  it('refuses a commented file', () => {
    const r = hookConfigStep('claude-code', '{ // c\n}');
    expect(isConflict(r)).toBe(true);
    expect(r).toEqual({ path: '.claude/settings.json', reason: 'cannot merge a commented or invalid JSON file; make it valid JSON without comments, then run the command again' });
  });
  it('refuses a file whose hooks or event list has another shape, and one that repeats a key', () => {
    expect(isConflict(hookConfigStep('claude-code', '[]'))).toBe(true);
    expect(isConflict(hookConfigStep('claude-code', '{"hooks": []}'))).toBe(true);
    expect(isConflict(hookConfigStep('codex', '{"hooks": {"PostToolUse": {}}}'))).toBe(true);
    expect(isConflict(hookConfigStep('codex', '{"a": 1, "a": 2}'))).toBe(true);
  });
});

describe('init then remove gives back the file byte for byte', () => {
  const cases: [string, string][] = [
    ['4-space indent, one-line arrays and aligned values', '{\n    "model":       "opus",\n    "permissions": {\n        "allow": [ "Bash(npm test)" ],\n        "deny":  [ ]\n    },\n    "env": { "A": 1.0, "B": 1e3, "10": 1, "2": 2 }\n}\n'],
    ['an existing PostToolUse group', '{\n    "hooks": {\n        "PostToolUse": [\n            { "matcher": "Bash", "hooks": [ { "type": "command", "command": "echo 1" } ] }\n        ]\n    },\n    "x": 1.50\n}\n'],
    ['two existing PostToolUse groups', '{\n  "hooks": {\n    "PostToolUse": [\n      {"matcher": "A", "hooks": []},\n\n      {"matcher": "B", "hooks": []}\n    ]\n  }\n}'],
    ['another event only', '{\n  "hooks": {\n    "Stop": [ { "hooks": [ { "type": "command", "command": "true" } ] } ]\n  }\n}\n'],
    ['an empty PostToolUse list with a space', '{\n  "hooks": {\n    "PostToolUse": [ ]\n  }\n}\n'],
    ['an empty PostToolUse list', '{ "hooks": { "PostToolUse": [] } }'],
    ['an empty PostToolUse list over lines', '{\n  "hooks": {\n    "PostToolUse": [\n    ]\n  }\n}\n'],
    ['an empty hooks object', '{\n  "a": 1,\n  "hooks": {}\n}\n'],
    ['an empty hooks object with a gap', '{\n  "hooks": {\n  }\n}\n'],
    ['no hooks at all', '{\n  "a": [1, 2, 3],\n  "b": { "10": 1.0e0 }\n}\n'],
    ['an empty root', '{}'],
    ['an empty root over lines', '{\n}\n'],
    ['a one-line file', '{"permissions":{"allow":["x"]},"n":1.0}'],
    ['CRLF line endings and tab indents', '{\r\n\t"permissions": {\r\n\t\t"allow": ["x"]\r\n\t},\r\n\t"hooks": {\r\n\t\t"PostToolUse": [\r\n\t\t\t{ "matcher": "Bash", "hooks": [] }\r\n\t\t]\r\n\t}\r\n}\r\n'],
    ['CRLF with no hooks', '{\r\n\t"a": 1\r\n}\r\n'],
    ['a single-element list', '{\n  "hooks": {\n    "PostToolUse": [ {"matcher": "Z", "hooks": []} ]\n  }\n}\n'],
  ];
  for (const agent of ['claude-code', 'codex'] as const) {
    for (const [name, before] of cases) {
      it(`${agent}: ${name}`, () => {
        const step = merged(agent, before);
        expect(step.before).toBe(before);
        expect(step.after).not.toBe(before);
        expect(kitHandlers(step.after)).toHaveLength(1);
        const before2 = JSON.parse(before) as Record<string, unknown>;
        const after2 = JSON.parse(step.after) as Record<string, unknown>;
        for (const k of Object.keys(before2)) if (k !== 'hooks') expect(after2[k]).toEqual(before2[k]);
        expect(step.reverse?.kind).toBe('json-hook-strip');
        expect(applyReversal(step.after, step.reverse!)).toBe(before);
        const again = merged(agent, step.after);
        expect(again.after).toBe(step.after);
      });
    }
  }
  it('records which containers the merge added', () => {
    const created = (text: string) => {
      const r = merged('claude-code', text).reverse;
      return r?.kind === 'json-hook-strip' ? r.created : undefined;
    };
    expect(created('{"hooks":{"PostToolUse":[ ]}}')).toEqual([]);
    expect(created('{"hooks":{"PostToolUse":[{"hooks":[]}]}}')).toEqual([]);
    expect(created('{"hooks":{}}')).toEqual([['hooks', 'PostToolUse']]);
    expect(created('{"hooks":{"Stop":[]}}')).toEqual([['hooks', 'PostToolUse']]);
    expect(created('{}')).toEqual([['hooks'], ['hooks', 'PostToolUse']]);
  });
});

describe('hookConfigStep replace and insert keep every other byte', () => {
  const GROUP_JSON = JSON.stringify(CLAUDE_GROUP);
  const oldGroup = { ...CLAUDE_GROUP, hooks: [{ ...CLAUDE_GROUP.hooks[0]!, timeout: 10 }] };
  const team = '{ "matcher": "Bash", "hooks": [] }';
  it('keeps a kit group the team laid out differently, byte for byte', () => {
    const indent = ' '.repeat(12);
    const laid = JSON.stringify(CLAUDE_GROUP, null, 4).split('\n').join('\n' + indent);
    const before = `{\n    "a":   1.0,\n    "hooks": {\n        "PostToolUse": [\n${indent}${laid},\n${indent}${team}\n        ]\n    }\n}\n`;
    const step = merged('claude-code', before);
    expect(step.after).toBe(before);
  });
  it('replaces only the old group, on one line', () => {
    const before = `{ "a": 1.0, "hooks": { "PostToolUse": [ ${JSON.stringify(oldGroup)} , ${team} ] } }`;
    const step = merged('claude-code', before);
    expect(step.after).toBe(`{ "a": 1.0, "hooks": { "PostToolUse": [ ${GROUP_JSON} , ${team} ] } }`);
  });
  it('replaces only the old group, over lines at its indent', () => {
    const indent = '      ';
    const old = JSON.stringify(oldGroup, null, 2).split('\n').join('\n' + indent);
    const fresh = JSON.stringify(CLAUDE_GROUP, null, 2).split('\n').join('\n' + indent);
    const mk = (g: string) => `{\n  "a": 1.0,\n  "hooks": {\n    "PostToolUse": [\n${indent}${team},\n${indent}${g}\n    ]\n  }\n}\n`;
    expect(merged('claude-code', mk(old)).after).toBe(mk(fresh));
  });
  it('inserts into a multi-line list at the indent of the element before it', () => {
    const indent = '      ';
    const before = `{\n  "hooks": {\n    "PostToolUse": [\n${indent}${team}\n    ]\n  }\n}\n`;
    const group = JSON.stringify(CLAUDE_GROUP, null, 2).split('\n').join('\n' + indent);
    expect(merged('claude-code', before).after).toBe(`{\n  "hooks": {\n    "PostToolUse": [\n${indent}${team},\n${indent}${group}\n    ]\n  }\n}\n`);
  });
});

describe('hookConfigStep slot, cost and package directory', () => {
  it('replaces the kit group even when the team has a string equal to the old placeholder', () => {
    // a test input: the string the first version of the merge used as its placeholder
    const text = JSON.stringify({ hooks: { PostToolUse: ['izzy-ds-merge-slot', { matcher: 'Edit', hooks: [{ type: 'command', command: 'node', args: CLAUDE_ARGS }] }] } });
    const step = merged('claude-code', text);
    expect(JSON.parse(step.after)).toEqual({ hooks: { PostToolUse: ['izzy-ds-merge-slot', CLAUDE_GROUP] } });
  });
  it('gives a Conflict, quickly, for a file holding many kit handlers', async () => {
    const handler = { type: 'command', command: 'node', args: [CLAUDE_ARGS[0], 'hook', '--agent', 'claude-code', '--source', 'project'] };
    const text = JSON.stringify({ hooks: { Stop: Array.from({ length: 1500 }, (_, i) => ({ matcher: `m${i}`, hooks: [handler] })) } });
    const run = await measured(() => hookConfigStep('claude-code', text));
    expect(isConflict(run.value)).toBe(true);
    expect((run.value as Conflict).path).toBe('.claude/settings.json');
    expect(run.cpu).toBeLessThan(500);
  });
  // PR #21 review, area 3: the count walks a host under the cap one element at a time, never spreading a whole list or
  // object into a call, which throws past V8's argument limit
  // Hang guard, not a speed bound: each hookConfigStep is linear work over the ~1 MB host (its spans read, the strip, the
  // result read again; 80-210 ms a call here, 0.65 s for the four, ledger x/wire-hooks-timing.txt), which ran past
  // vitest's 5 s default under parallel suites on this machine. The 1 MiB cap is what bounds it.
  it('merges or gives a Conflict, never a throw, for a host under 1 MiB made of one flat list or one wide object', { timeout: 30_000 }, () => {
    const flat = JSON.stringify({ x: Array.from({ length: 500_000 }, () => 0) }); // test input: 1 MB, one flat list
    const wide = JSON.stringify({ x: Object.fromEntries(Array.from({ length: 110_000 }, (_, i) => [i.toString(36), 0])) }); // test input: one wide object
    for (const text of [flat, wide]) {
      expect(text.length).toBeLessThanOrEqual(1024 * 1024);
      for (const agent of ['claude-code', 'codex'] as const) expect(() => hookConfigStep(agent, text)).not.toThrow();
    }
  });
  it('gives a Conflict for a file over 1 MiB', () => {
    const text = JSON.stringify({ note: 'x'.repeat(1024 * 1024 + 1) });
    const r = hookConfigStep('codex', text);
    expect(isConflict(r)).toBe(true);
    expect((r as Conflict).reason).toContain('larger than 1 MiB');
  });
  // PR #21 review, area 3: the cap bounds the scan, so it comes first: a file past it that isn't JSON is refused as too
  // large, never scanned (test input: 1 MiB and a byte of unclosed brackets)
  it('refuses a file over 1 MiB before it scans it, and a host it was never handed whole (TOO_LARGE)', () => {
    const r = hookConfigStep('codex', '['.repeat(1024 * 1024 + 1));
    const tooLarge = 'cannot merge a file larger than 1 MiB; make it smaller than 1 MiB, then run the command again';
    expect((r as Conflict).reason).toBe(tooLarge);
    expect((hookConfigStep('claude-code', TOO_LARGE) as Conflict).reason).toBe(tooLarge);
  });
  it('still merges a file with a few kit handlers', () => {
    const handler = { type: 'command', command: 'node', args: [CLAUDE_ARGS[0], 'hook', '--agent', 'claude-code', '--source', 'project'] };
    const text = JSON.stringify({ hooks: { Stop: [{ hooks: [handler] }, { hooks: [handler] }] } });
    expect(kitHandlers(merged('claude-code', text).after)).toHaveLength(1);
  });
  for (const dir of ['my app', 'web/', '../up', '/abs', 'a b/c']) {
    for (const agent of ['claude-code', 'codex'] as const) {
      it(`${agent}: refuses the package directory ${JSON.stringify(dir)} and names it`, () => {
        const r = hookConfigStep(agent, null, dir);
        expect(isConflict(r)).toBe(true);
        expect((r as Conflict).reason).toContain('packageDir');
        expect((r as Conflict).reason).toContain(JSON.stringify(dir));
      });
    }
  }
  it('accepts a plain nested package directory', () => {
    expect(isConflict(hookConfigStep('claude-code', null, 'apps/web'))).toBe(false);
  });
});

describe('izzyHookListing', () => {
  it('lists what the merge writes, with the command line as it runs', () => {
    expect(izzyHookListing('claude-code')).toEqual({
      agent: 'claude-code',
      owner: 'izzy-ds',
      file: '.claude/settings.json',
      event: 'PostToolUse',
      matcher: 'Edit|Write',
      command: `node ${CLAUDE_ARGS.join(' ')}`,
      timeout: 30,
    });
    expect(izzyHookListing('codex', 'web')).toMatchObject({
      agent: 'codex',
      owner: 'izzy-ds',
      file: '.codex/hooks.json',
      matcher: 'apply_patch|Edit|Write',
      command: 'F="$(git rev-parse --show-toplevel)/web/node_modules/izzy-ds/dist/cli/index.js"; [ ! -f "$F" ] || node "$F" hook --agent codex',
    });
  });
});

describe('pluginHooksJson', () => {
  // the command goes through the plugin's own guard file (test/repo/plugin.test.ts): a project without izzy-ds gets
  // nothing from it
  it('is the Claude Code entry with the plugin source, behind the plugin guard', () => {
    const text = pluginHooksJson();
    expect(text.endsWith('\n')).toBe(true);
    expect(JSON.parse(text)).toEqual({
      description: 'izzy-ds edit-tier check for Swift and Kotlin files',
      hooks: {
        PostToolUse: [
          {
            matcher: 'Edit|Write',
            hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/izzy-ds-hook.mjs', ...CLAUDE_ARGS.slice(0, 5), 'plugin'], timeout: 30, statusMessage: 'izzy-ds edit-tier check' }],
          },
        ],
      },
    });
    expect(text).not.toMatch(/npx|@latest/);
  });
});
