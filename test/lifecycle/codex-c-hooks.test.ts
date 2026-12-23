// Codex whole-branch review, group c: the hook host merge (A3-5, A3-6). Every host text below is a test input.
import { describe, expect, it } from 'vitest';
import { applyReversal } from '../../src/lifecycle/plan/ownership.js';
import type { ApplyStep, Conflict } from '../../src/lifecycle/plan/types.js';
import { HOOK_HOST_MAX, TOO_LARGE, hookConfigStep } from '../../src/lifecycle/wire/hooks.js';
import { limit } from '../helpers/limits.js';

const fresh = (): string => {
  const s = hookConfigStep('claude-code', null) as Extract<ApplyStep, { kind: 'integrate' }>;
  return s.after;
};
// a host whose PostToolUse list holds `team` (raw JSON text) and then the kit group, as the kit wrote it
const withTeamFirst = (team: string): string => fresh().replace('"PostToolUse": [\n      {', `"PostToolUse": [\n      ${team},\n      {`);

describe('A3-5: the placeholder never matches a team element, however it is spelled', () => {
  it('a team string whose JSON escape decodes to the placeholder stays byte for byte', () => {
    const host = withTeamFirst('"izzy-ds\\u002dmerge-slot"');
    expect(JSON.parse(host).hooks.PostToolUse[0]).toBe('izzy-ds-merge-slot');
    const step = hookConfigStep('claude-code', host) as Extract<ApplyStep, { kind: 'integrate' }>;
    expect(step.kind).toBe('integrate');
    expect(step.after).toBe(host); // the kit group is already the current one, so nothing changes
  });

  it('the decoded placeholder with a numbered suffix is skipped too, and the kit group is replaced in place', () => {
    const old = fresh().replace('"timeout": 30', '"timeout": 5'); // an older kit group: another timeout
    const host = old.replace('"PostToolUse": [\n      {', '"PostToolUse": [\n      "izzy-ds-merge-slot",\n      "izzy-ds-merge-slot-1",\n      {');
    const step = hookConfigStep('claude-code', host) as Extract<ApplyStep, { kind: 'integrate' }>;
    expect(step.after).toBe(host.replace('"timeout": 5', '"timeout": 30'));
  });

  it('a long matching suffix costs no repeated whole-file search', () => {
    const host = withTeamFirst(JSON.stringify(`izzy-ds-merge-slot${'_'.repeat(400_000)}`));
    const started = performance.now();
    const step = hookConfigStep('claude-code', host) as Extract<ApplyStep, { kind: 'integrate' }>;
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(step.after).toBe(host);
  }, limit(20_000));
});

describe('A3-6: every refusal names a way out that passes the next check', () => {
  const reason = (current: string | typeof TOO_LARGE) => (hookConfigStep('claude-code', current) as Conflict).reason;
  it('too large: make it smaller than 1 MiB, not add the entry by hand', () => {
    expect(HOOK_HOST_MAX).toBe(1024 * 1024);
    expect(reason(TOO_LARGE)).toBe('cannot merge a file larger than 1 MiB; make it smaller than 1 MiB, then run the command again');
  });
  it.each([
    ['{ // a comment\n}', 'cannot merge a commented or invalid JSON file; make it valid JSON without comments, then run the command again'],
    ['{"a":1,"a":2}', 'cannot merge a JSON file that repeats a key; remove the repeated key, then run the command again'],
    ['[]', 'cannot merge a file whose top level is not an object; make it a JSON object, then run the command again'],
    ['{"hooks":[]}', 'cannot merge a file whose "hooks" is not an object; make "hooks" an object, then run the command again'],
    ['{"hooks":{"PostToolUse":{}}}', 'cannot merge a file whose "hooks.PostToolUse" is not a list; make "hooks.PostToolUse" a list, then run the command again'],
  ])('%s', (host, message) => {
    expect(reason(host)).toBe(message);
  });
  it('a host nested too deep: flatten it', () => {
    const deep = `{"x":${'['.repeat(2000)}${']'.repeat(2000)}}`;
    expect(reason(deep)).toBe('cannot merge a JSON file nested this deep; nest it less deeply, then run the command again');
  });
  it('a host holding many kit handlers: remove the extras', () => {
    const group = JSON.parse(fresh()).hooks.PostToolUse[0];
    const host = JSON.stringify({ hooks: { PostToolUse: Array.from({ length: 70 }, () => group) } });
    expect(reason(host)).toBe('cannot merge a file holding more than 64 izzy-ds hook entries; remove the repeated izzy-ds entries, then run the command again');
  });
  it('the strip of a merged host still gives the team file back (unchanged reversal)', () => {
    const host = withTeamFirst('"team"');
    const step = hookConfigStep('claude-code', host) as Extract<ApplyStep, { kind: 'integrate' }>;
    expect(applyReversal(step.after, step.reverse!)).toContain('"team"');
  });
});
