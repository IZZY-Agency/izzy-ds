// The compiled check's compile child (Plan 4 Task 4; PR #13 row 10), built to dist/web/compile-child.js.
// preprocessor-compile.ts forks it without a shell, once per language a run compiles, with the argv
// `<scss|less> <compiler> <repo root> <package dir>`, and sends it one CompileRequest at a time over IPC; it answers
// each with a CompileReply. The compiler runs here, under every confinement rule it has in process (the same importer,
// the same Less guard: `childCompiler`), so a compile that never ends blocks only this process, which the parent kills
// with its process group at the deadline. It exits when its IPC channel closes. The trust-boundary hook
// (tool-guard.ts) holds for its whole life, so the compiler and all it loads are checked: a refused load answers the
// compile with `refused`, and the parent fails the run's stylelint unit with it.
//
// PR #14 row 2: with the argv `tailwind <repo root> <package dir>` it runs the Tailwind check's compile and build
// instead (`childTailwind`, one TailwindRequest at a time), under the same hook; the parent forks it with a heap cap.
import path from 'node:path';
import { classifyProject } from '../project.js';
import { holdToolGuard } from '../tool-guard.js';
import type { CompilerName, ToolRefusedError } from '../tools.js';
import { childCompiler, childRefusal, type CompileReply, type CompileRequest } from './preprocessor-compile.js';
import { childTailwind, type TailwindReply, type TailwindRequest } from './tailwind-compile.js';

const COMPILERS: Record<'scss' | 'less', readonly CompilerName[]> = { scss: ['sass', 'sass-embedded'], less: ['less'] };

const argv = process.argv.slice(2);
if (argv[0] === 'tailwind') tailwindChild(argv.slice(1));
else compilerChild(argv);

function tailwindChild([root, dir, ...rest]: string[]): void {
  if (process.send === undefined || root === undefined || !path.isAbsolute(root) || dir === undefined || !path.isAbsolute(dir) || rest.length > 0) {
    process.stderr.write('izzy-ds compile child: run only by izzy-ds check, with tailwind <root> <dir> and an IPC channel\n');
    process.exit(2);
  }
  let guard: { readonly refusals: readonly ToolRefusedError[] } | { error: string };
  try {
    guard = holdToolGuard(root);
  } catch (err) {
    guard = { error: err instanceof Error ? err.message : String(err) };
  }
  const project = { ...classifyProject({}, {}), root, dir };
  process.on('message', (req: TailwindRequest) => {
    if ('error' in guard) {
      process.send?.({ id: req.id, ok: false, error: guard.error, refused: true } satisfies TailwindReply);
      return;
    }
    const { refusals } = guard;
    const before = refusals.length;
    void childTailwind(project, req).then((reply) => {
      const refusal = refusals[before];
      process.send?.(refusal !== undefined ? ({ id: req.id, ok: false, error: refusal.message, refused: true, refusal: childRefusal(refusal) } satisfies TailwindReply) : reply);
    });
  });
  process.on('disconnect', () => process.exit(0));
}

function compilerChild([lang, compiler, root, dir, ...rest]: string[]): void {
if (
  process.send === undefined ||
  (lang !== 'scss' && lang !== 'less') ||
  !COMPILERS[lang].includes(compiler as CompilerName) ||
  root === undefined ||
  !path.isAbsolute(root) ||
  dir === undefined ||
  !path.isAbsolute(dir) ||
  rest.length > 0
) {
  process.stderr.write('izzy-ds compile child: run only by izzy-ds check, with <scss|less> <compiler> <root> <dir> and an IPC channel\n');
  process.exit(2);
}

// before the compiler loads; git refusing the repo (or failing in it) refuses every compile
let guard: { readonly refusals: readonly ToolRefusedError[] } | { error: string };
try {
  guard = holdToolGuard(root);
} catch (err) {
  guard = { error: err instanceof Error ? err.message : String(err) };
}
const compile = childCompiler({ lang, compiler: compiler as CompilerName, root, dir });
process.on('message', (req: CompileRequest) => {
  if ('error' in guard) {
    process.send?.({ id: req.id, ok: false, error: guard.error, refused: true } satisfies CompileReply);
    return;
  }
  const { refusals } = guard;
  const before = refusals.length;
  void compile(req).then((reply) => {
    const refusal = refusals[before];
    process.send?.(refusal !== undefined ? ({ id: req.id, ok: false, error: refusal.message, refused: true, refusal: childRefusal(refusal) } satisfies CompileReply) : reply);
  });
});
process.on('disconnect', () => process.exit(0));
}
