// The compiled check's compile child (Plan 4 Task 4; PR #13 row 10), built to dist/web/compile-child.js.
// preprocessor-compile.ts forks it without a shell, once per language a run compiles, with the argv
// `<scss|less> <compiler> <repo root> <package dir>`, and sends it one CompileRequest at a time over IPC; it answers
// each with a CompileReply. The compiler runs here, under every confinement rule it has in process (the same importer,
// the same Less guard: `childCompiler`), so a compile that never ends blocks only this process, which the parent kills
// with its process group at the deadline. It exits when its IPC channel closes.
import path from 'node:path';
import type { CompilerName } from '../tools.js';
import { childCompiler, type CompileRequest } from './preprocessor-compile.js';

const COMPILERS: Record<'scss' | 'less', readonly CompilerName[]> = { scss: ['sass', 'sass-embedded'], less: ['less'] };

const [lang, compiler, root, dir, ...rest] = process.argv.slice(2);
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

const compile = childCompiler({ lang, compiler: compiler as CompilerName, root, dir });
process.on('message', (req: CompileRequest) => {
  void compile(req).then((reply) => process.send?.(reply));
});
process.on('disconnect', () => process.exit(0));
