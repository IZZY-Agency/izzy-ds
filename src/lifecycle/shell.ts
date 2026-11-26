// One shell word for every command line izzy-ds prints or renders (PR #21 review): a printed next step (localCli), the
// generated CI workflow's run lines (ci/workflow.ts) and the ways out that name a path (user-dir.ts, apply.ts). A word of
// letters, digits and `@ + . _ / -` stays as it is; anything else is single-quoted, each `'` as `'\''`.
export const shellWord = (s: string): string => (/^[A-Za-z0-9@+._/-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);
