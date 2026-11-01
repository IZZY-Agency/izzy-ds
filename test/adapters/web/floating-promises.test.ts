// PR #14 fixes 5, row 1: no promise the kit stores rejects while nothing handles it. Node ends the process on such a
// rejection, so one that a run never awaits (the slow suite's flake: an ENOENT realpath from a temp repo removed
// mid-run) took the whole run down. This file doesn't mock node:fs/promises: a spy on it attaches its own handler to
// every promise it returns, which would hide exactly what is checked here. Every folder here is a test input.
import * as fsp from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { designLookups } from '../../../src/adapters/web/source/impeccable-design.js';
import { tempDir } from '../../helpers/temp.js';

// The reasons Node reports as unhandled while `run` goes on, and a timer after it: Node reports a rejection nothing
// handles once the microtasks drain.
async function unhandledDuring(run: () => Promise<void>): Promise<unknown[]> {
  const seen: unknown[] = [];
  const onUnhandled = (reason: unknown) => void seen.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    await run();
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
  return seen;
}

describe('designLookups keeps its memoised promises handled', () => {
  it("gives no unhandled rejection for a root whose realpath fails, and the lookup's caller still sees the error", async () => {
    const missing = path.join(realpathSync(tempDir('izzy-ds-lookup-gone-')), 'repo'); // never made
    let lookup: ReturnType<typeof designLookups> | undefined;
    const unhandled = await unhandledDuring(async () => {
      lookup = designLookups(missing); // resolves the root's real path at once, and keeps it until a lookup needs it
      await fsp.realpath(missing).catch(() => undefined); // the eager one has failed by the time this one has
    });
    expect(unhandled).toEqual([]);
    await expect(lookup!(path.join(missing, 'src/a.css'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
