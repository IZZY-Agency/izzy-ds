// Unit ids below are test inputs.
import { describe, expect, it } from 'vitest';
import { parseRenderedUnitId, renderedUnitId } from '../../src/check/units.js';
import type { RenderConfig } from '../../src/core/types.js';

const cfg: RenderConfig = { brand: 'izzy', appearance: 'dark', direction: 'rtl', textSize: 'largest', locale: 'en' };

describe('renderedUnitId / parseRenderedUnitId', () => {
  it('formats and round-trips both forms', () => {
    const id = renderedUnitId('web', 'Button', 'disabled', cfg);
    expect(id).toBe('web:rendered:Button/disabled@izzy,dark,rtl,largest,en');
    expect(renderedUnitId('web', 'Button', 'disabled', cfg, 'snapshot')).toBe(`${id}#snapshot`);
    expect(parseRenderedUnitId(id)).toEqual({
      platform: 'web', component: 'Button', state: 'disabled', configKey: 'izzy,dark,rtl,largest,en', config: cfg,
    });
    const p = parseRenderedUnitId(`${id}#snapshot`)!;
    expect(p.check).toBe('snapshot');
    expect(p.config).toEqual(cfg);
    expect(parseRenderedUnitId(id)!.check).toBeUndefined();
  });
  it('parts containing , / @ # are encoded and round-trip', () => {
    const c: RenderConfig = { brand: 'a,b/c@d#e', appearance: 'high-contrast', direction: 'ltr', textSize: 'default', locale: 'ar-XB' };
    const id = renderedUnitId('android', 'Button', 'a/b,c@d#e', c, 'x#y');
    const p = parseRenderedUnitId(id)!;
    expect(p.state).toBe('a/b,c@d#e');
    expect(p.config).toEqual(c);
    expect(p.check).toBe('x#y');
  });
  it('a non-five-part config text parses with config null', () => {
    const p = parseRenderedUnitId('ios:rendered:Button/disabled@dark-rtl-largest')!;
    expect(p).toEqual({ platform: 'ios', component: 'Button', state: 'disabled', configKey: 'dark-rtl-largest', config: null });
    expect(p.check).toBeUndefined();
  });
  it('a five-part config with an invalid direction or text size parses with config null', () => {
    const p = parseRenderedUnitId('web:rendered:Button/hover@izzy,light,sideways,default,en')!;
    expect(p).toEqual({ platform: 'web', component: 'Button', state: 'hover', configKey: 'izzy,light,sideways,default,en', config: null });
    expect(parseRenderedUnitId('web:rendered:Button/hover@izzy,light,ltr,huge,en')!.config).toBeNull();
  });
  it('a malformed percent escape anywhere returns null', () => {
    for (const u of ['web:rendered:Button/ho%ZZver@izzy,light,ltr,default,en', 'web:rendered:Button/hover@izzy,light,ltr,default,en#a%Z']) {
      expect(parseRenderedUnitId(u)).toBeNull();
    }
  });
  it('an opaque config key with a malformed escape returns null', () => {
    expect(parseRenderedUnitId('web:rendered:Button/default@%ZZ')).toBeNull();
  });
  it('refuses an empty check name, which could not round-trip', () => {
    const cfg = { brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' } as const;
    expect(() => renderedUnitId('web', 'Button', 'default', cfg, '')).toThrow('empty check name');
  });
  it('rejects non component units', () => {
    for (const u of ['web:source:src/a.css', 'web:rendered:route:/services@x', 'web:rendered:Button/disabled']) {
      expect(parseRenderedUnitId(u)).toBeNull();
    }
  });
});
