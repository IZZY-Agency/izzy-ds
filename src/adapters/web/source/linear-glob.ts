// Pattern matching in time linear in the text, for the globs impeccable reads from repo content (detector.ignoreFiles,
// an ignoreValues entry's files, workspace patterns). impeccable's engine matches them with Rust's regex crate, which
// never backtracks; a JavaScript RegExp built from the same text can backtrack exponentially (`*a` repeated, against a
// long run of `a`) and stall the run. A pattern here is a sequence of terms, each a one-code-point atom matched once,
// any number of times or at most once, or a choice between term sequences. It compiles to a Thompson NFA, simulated
// one code point at a time over the set of live states: O(text length × pattern size), whatever the pattern.

/** A test of one code point. */
export type Atom = (codePoint: number) => boolean;

/** One term: an atom once (`one`), any number of times (`star`) or at most once (`opt`); or a choice of sequences. */
export type Term = { atom: Atom; rep: 'one' | 'star' | 'opt' } | { alt: Term[][] };

/** A compiled pattern: whether it matches the whole of a text. */
export interface LinearPattern {
  test(text: string): boolean;
}

// An NFA state: free moves (`eps`), and at most one move that consumes a code point the atom accepts.
interface State {
  eps: number[];
  atom?: Atom;
  to?: number;
}

/** A pattern matching exactly the texts the terms spell, from the first code point to the last. */
export function compileTerms(terms: readonly Term[]): LinearPattern {
  const states: State[] = [];
  const state = () => states.push({ eps: [] }) - 1;
  // the terms from `from` on; returns the state they end in
  const build = (seq: readonly Term[], from: number): number => {
    let cur = from;
    for (const t of seq) {
      if ('alt' in t) {
        const end = state();
        for (const branch of t.alt) {
          const start = state();
          states[cur]!.eps.push(start);
          states[build(branch, start)]!.eps.push(end);
        }
        cur = end;
      } else if (t.rep === 'star') {
        const loop = state();
        const after = state();
        states[cur]!.eps.push(loop);
        Object.assign(states[loop]!, { atom: t.atom, to: loop });
        states[loop]!.eps.push(after);
        cur = after;
      } else {
        const at = state();
        const after = state();
        states[cur]!.eps.push(at);
        Object.assign(states[at]!, { atom: t.atom, to: after });
        if (t.rep === 'opt') states[cur]!.eps.push(after);
        cur = after;
      }
    }
    return cur;
  };
  const start = state();
  const accept = build(terms, start);

  return {
    test(text: string): boolean {
      const seen = new Int32Array(states.length).fill(-1); // the step a state was last added in
      let step = 0;
      // `from` and every state free moves reach from it, each once per step
      const close = (from: number, into: number[]) => {
        const stack = [from];
        while (stack.length > 0) {
          const s = stack.pop()!;
          if (seen[s] === step) continue;
          seen[s] = step;
          into.push(s);
          for (const e of states[s]!.eps) if (seen[e] !== step) stack.push(e);
        }
      };
      let live: number[] = [];
      close(start, live);
      for (const ch of text) {
        const cp = ch.codePointAt(0)!;
        step++;
        const next: number[] = [];
        for (const s of live) {
          const { atom, to } = states[s]!;
          if (atom !== undefined && to !== undefined && atom(cp)) close(to, next);
        }
        if (next.length === 0) return false;
        live = next;
      }
      return live.includes(accept);
    },
  };
}

/** An atom that accepts exactly one code point (the first of `c`). */
export const literal = (c: string): Atom => {
  const want = c.codePointAt(0)!;
  return (cp) => cp === want;
};
