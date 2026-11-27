// Counts the elements Array.prototype's scanning methods visit while `fn` runs (Codex re-check 4 T1-12): a membership
// check done by scanning an array per item shows up as items x length visits, whatever the outer loop counts.
const SCANS = ['includes', 'indexOf', 'lastIndexOf', 'find', 'findIndex', 'findLast', 'findLastIndex', 'some', 'every', 'filter'] as const;

export async function countArrayScans<T>(fn: () => T | Promise<T>): Promise<{ result: T; visited: number }> {
  const proto = Array.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  const saved = SCANS.map((name) => [name, proto[name]!] as const);
  let visited = 0;
  for (const [name, original] of saved) {
    proto[name] = function (this: unknown[], ...args: unknown[]) {
      visited += this.length;
      return original.apply(this, args);
    };
  }
  try {
    return { result: await fn(), visited };
  } finally {
    for (const [name, original] of saved) proto[name] = original;
  }
}
