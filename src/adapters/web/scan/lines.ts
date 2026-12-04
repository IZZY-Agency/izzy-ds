// The adoption scan's one line index (PR #44 review 1, S08): CRLF, a lone CR and LF each end a line, as editors and
// postcss's own line counting agree for the files a project keeps. Built once per file; every line the scan reports
// (a stylesheet's, a <style> block's) is read from it.

/** The offset where each line starts (line 1 at 0). */
export function lineIndex(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13) {
      if (text.charCodeAt(i + 1) === 10) i++;
      starts.push(i + 1);
    } else if (c === 10) starts.push(i + 1);
  }
  return starts;
}

/** The 1-based line holding the character at `offset`. */
export function lineAt(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}
