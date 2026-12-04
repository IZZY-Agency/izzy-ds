// Review 1 L07, L08. Printed commands must paste and run.
// L07: a command already rendered with its root (`… --root <word>`) is left whole: a root that itself holds a stored
// prefix (`npx izzy-ds@<version>`, `run npx izzy-ds@<version> `) is never rewritten inside its quoted word.
// L08: PowerShell runs a quoted executable only through the call operator, single- or double-quoted alike.
// Every root and path below is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { asPrinted, kitVersion, localCli, neutralNpx, printedTexts } from '../../src/lifecycle/package.js';
import { printedExe } from '../../src/lifecycle/shell.js';
import { tempDir } from '../helpers/temp.js';

const V = kitVersion();

describe('L07: a rendered root holding a stored prefix', () => {
  for (const shell of ['posix', 'powershell'] as const) {
    it(`is left whole by asPrinted (${shell})`, () => {
      const odd = `/tmp/a npx izzy-ds@${V} b`;
      const step = `${neutralNpx(V, odd, shell)} apply --rollback`;
      expect(asPrinted(step, [localCli('.'), `npx izzy-ds@${V}`], 'PRINTED')).toBe(step);
      // a stored command elsewhere in the same text is still rendered
      expect(asPrinted(`${step}; then npx izzy-ds@${V} build`, [`npx izzy-ds@${V}`], 'PRINTED')).toBe(`${step}; then PRINTED build`);
    });
  }

  it('is left whole by printedTexts', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-ds-l07-'));
    fs.mkdirSync(path.join(root, '.izzy-ds'));
    const odd = `/tmp/x run npx izzy-ds@${V} y`;
    const text = `the apply stopped; run ${neutralNpx(V, odd, 'posix')} apply --rollback`;
    expect((await printedTexts(root, '.', undefined, root))(text)).toBe(text);
  });
});

describe('L08: a quoted PowerShell executable gets the call operator', () => {
  it('in the single-quoted and the double-quoted form', () => {
    expect(printedExe("C:\\a b\\node_modules\\.bin\\izzy-ds.cmd", 'powershell')).toBe("& 'C:\\a b\\node_modules\\.bin\\izzy-ds.cmd'");
    const exe = printedExe('C:\\a\u202eb\\node_modules\\.bin\\izzy-ds.cmd', 'powershell');
    expect(exe.startsWith('& "')).toBe(true);
  });
});
