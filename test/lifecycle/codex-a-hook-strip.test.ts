// Codex review of PR #21, finding A1-8: stripping izzy-ds's hooks from a hook host copied every event seen so far for
// each event (withKey), so a host under 1 MiB with many distinct empty event lists, and no kit handler at all, took
// quadratic work. The hook host here is a test input.
import { describe, expect, it } from 'vitest';
import { IZZY_HOOK_MARKER, applyReversal } from '../../src/lifecycle/plan/ownership.js';

describe('the hook strip over many events (A1-8)', () => {
  it('strips a host of 60,000 empty event lists in bounded time, keeping each', () => {
    const events: Record<string, unknown[]> = {};
    for (let i = 0; i < 60_000; i++) events[`E${i}`] = [];
    events['E0'] = [{ matcher: 'x', hooks: [{ type: 'command', command: 'team-hook (test input)' }] }];
    const text = JSON.stringify({ hooks: events });
    expect(text.length).toBeLessThan(1024 * 1024);
    const started = Date.now();
    const out = applyReversal(text, { kind: 'json-hook-strip', marker: IZZY_HOOK_MARKER });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(out === null ? text : out).toBe(text); // nothing of izzy-ds's to strip: the host is kept as it is
  }, 120_000);
});
