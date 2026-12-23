// Task 11 real run: the adoption scan (and doctor's styling area, which runs it) must not read the kit's own generated
// token package as the project's styling. The package is the real iOS token output of the example's token source
// (examples/izzy/tokens); a copy of one of its colour sets inside the app's own catalog is the control. No Swift file, so
// nothing is spawned.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanIos } from '../../../src/adapters/ios/scan.js';
import { iosTokenOutput } from '../../../src/adapters/ios/tokens/output.js';
import { loadTokenSource } from '../../../src/tokens/resolve.js';
import { onMac } from '../../helpers/mac-only.js';
import { tempDir } from '../../helpers/temp.js';
import { deps, tools } from './source/support.js';
import { config as tokenConfig } from './tokens/sets.js';

describe('scanIos and the generated token package', () => {
  it.runIf(onMac())('reads no colour set or Swift file under tokens-dist/ or .izzy-ds/, and still reads the app catalog (macOS: off it the scan reads nothing)', async () => {
    const root = tempDir('izzy-ds-ios-scan-generated-');
    cpSync('examples/izzy/tokens', path.join(root, 'tokens'), { recursive: true });
    const generated = await iosTokenOutput.generate((await loadTokenSource(root)).set, tokenConfig({ role: 'both', prefix: 'izzy' }));
    for (const f of generated) {
      mkdirSync(path.dirname(path.join(root, f.path)), { recursive: true });
      writeFileSync(path.join(root, f.path), f.contents);
    }
    const colorset = generated.find((f) => f.path.endsWith('.colorset/Contents.json'))!;
    // The other folders izzy-ds writes in a project: a consumer's home mirror, the installed test kit and tools package,
    // and the caches of the edit and rendered tiers. The same package copied into each must not be read either.
    const kitWritten = ['.izzy-ds/home', '.izzy-ds/ios/IzzyDSTestKit', '.izzy-ds/ios/tools', '.izzy-ds/cache/ios/DerivedData'];
    for (const dir of kitWritten) {
      for (const f of generated) {
        mkdirSync(path.dirname(path.join(root, dir, f.path)), { recursive: true });
        writeFileSync(path.join(root, dir, f.path), f.contents);
      }
    }
    const { exec, calls } = tools();
    const before = await scanIos(root, deps(exec));
    expect(calls).toEqual([]);
    expect(before.unsupported.filter((u) => u.includes('tokens-dist/'))).toEqual([]);
    expect(before.values.filter((v) => v.file.startsWith('tokens-dist/'))).toEqual([]);
    expect([...before.values.map((v) => v.file), ...before.unsupported].filter((x) => x.includes('.izzy-ds'))).toEqual([]);
    const own = 'App/Assets.xcassets/brand.colorset/Contents.json';
    mkdirSync(path.dirname(path.join(root, own)), { recursive: true });
    writeFileSync(path.join(root, own), readFileSync(path.join(root, colorset.path)));
    writeFileSync(path.join(root, 'App/Assets.xcassets/Contents.json'), '{"info":{"author":"xcode","version":1}}\n'); // test input
    const after = await scanIos(root, deps(exec));
    expect([...after.values.map((v) => v.file), ...after.unsupported].some((x) => x.includes('App/Assets.xcassets/brand.colorset'))).toBe(true);
  });
});
