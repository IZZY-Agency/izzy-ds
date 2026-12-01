// Counts the elements Array.prototype's scanning methods visit while `fn` runs (Codex re-check 4 T1-12): a membership
// check done by scanning an array per item shows up as items x length visits, whatever the outer loop counts.
// With `sites` (round 5), also by call site: the first two stack frames of each scan, for a failing expectation's message
// (a stack per call, so only asked for when a count has to be explained).
const SCANS = ['includes', 'indexOf', 'lastIndexOf', 'find', 'findIndex', 'findLast', 'findLastIndex', 'some', 'every', 'filter'] as const;

export async function countArrayScans<T>(fn: () => T | Promise<T>, opts: { sites?: boolean } = {}): Promise<{ result: T; visited: number; sites: Map<string, number> }> {
  const proto = Array.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  const saved = SCANS.map((name) => [name, proto[name]!] as const);
  let visited = 0;
  const sites = new Map<string, number>();
  let inside = false; // the stack's own formatting may scan arrays: not counted as a site
  for (const [name, original] of saved) {
    proto[name] = function (this: unknown[], ...args: unknown[]) {
      visited += this.length;
      if (opts.sites === true && !inside) {
        inside = true;
        const at = (new Error().stack ?? '').split('\n').slice(2, 4).map((l) => l.trim().replace(/^at /, '')).join(' <- ');
        sites.set(`${name} ${at}`, (sites.get(`${name} ${at}`) ?? 0) + this.length);
        inside = false;
      }
      return original.apply(this, args);
    };
  }
  try {
    return { result: await fn(), visited, sites };
  } finally {
    for (const [name, original] of saved) proto[name] = original;
  }
}

/**
 * Round 5 (Windows CI on cfa46b6): the property "O(N) visits, never O(N^2)" checked on every platform, whatever the
 * constant per item: the visits at n, 2n and 4n items give the increments d1 (n to 2n) and d2 (2n to 4n). Linear growth
 * gives d2 = 2 * d1, a quadratic term d2 = 4 * d1; the bound 3 * d1 lies between. `at(n, sites)` counts at n items. When
 * the bound fails, the message lists the call sites whose visits grew most from 2n to 4n.
 */
export async function expectLinearScans(at: (n: number, sites: boolean) => Promise<{ visited: number; sites: Map<string, number> }>, n: number): Promise<{ d1: number; d2: number }> {
  const [one, two, four] = [(await at(n, false)).visited, (await at(2 * n, false)).visited, (await at(4 * n, false)).visited];
  const [d1, d2] = [two - one, four - two];
  if (d1 > 0 && d2 <= 3 * d1) return { d1, d2 };
  const [a, b] = [(await at(2 * n, true)).sites, (await at(4 * n, true)).sites];
  const grew = [...b].map(([k, v]) => [k, v - (a.get(k) ?? 0)] as const).filter(([, d]) => d > 0).sort((x, y) => y[1] - x[1]);
  throw new Error(
    `array scans at ${n}/${2 * n}/${4 * n} items: ${one}/${two}/${four}; increments ${d1} then ${d2} (linear: ${2 * d1}, bound ${3 * d1})\n` +
      grew.slice(0, 15).map(([k, d]) => `  +${d} ${k}`).join('\n'),
  );
}
