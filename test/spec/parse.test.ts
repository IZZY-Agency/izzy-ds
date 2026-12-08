// All spec text below is test input (derived from the design §6.2 example).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FIXTURE_KINDS,
  REQUIRED_SECTIONS,
  SPEC_FORMATS,
  SPEC_NAME,
  SpecError,
  kebabName,
  parseSpec,
} from '../../src/spec/parse.js';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const BUTTON = read('fixtures/specs/components/button.md');
const FORM_ROW = read('fixtures/specs/patterns/form-row.md');
const BUTTON_FILE = 'specs/components/button.md';

const tokens4 = ['color.action.primary', 'color.text.on-action', 'radius.control', 'space.inline.md'];

function failure(text: string, file = BUTTON_FILE): SpecError {
  try {
    parseSpec(text, file);
  } catch (err) {
    expect(err).toBeInstanceOf(SpecError);
    return err as SpecError;
  }
  throw new Error('expected parseSpec to throw');
}
function swap(text: string, from: string, to: string): string {
  expect(text).toContain(from);
  return text.replace(from, to);
}

describe('constants', () => {
  it('exports the exact format names', () => {
    expect(SPEC_FORMATS).toEqual({ component: 'izzy-ds/component@1', pattern: 'izzy-ds/pattern@1' });
    expect(REQUIRED_SECTIONS).toHaveLength(7);
    expect(FIXTURE_KINDS).toHaveLength(6);
    expect(SPEC_NAME.test('Button')).toBe(true);
    expect(SPEC_NAME.test('button')).toBe(false);
  });
});

describe('kebabName', () => {
  it.each([
    ['Button', 'button'],
    ['TextField', 'text-field'],
    ['IconButton2', 'icon-button2'],
    ['EmptyState', 'empty-state'],
  ])('%s -> %s', (name, kebab) => {
    expect(kebabName(name)).toBe(kebab);
  });
});

describe('parseSpec', () => {
  it('parses the Button fixture', () => {
    expect(parseSpec(BUTTON, BUTTON_FILE)).toEqual({
      kind: 'component',
      name: 'Button',
      status: 'stable',
      platforms: ['web', 'ios', 'android'],
      builtFrom: ['Icon', 'Spinner'],
      tokens: { web: tokens4, ios: tokens4, android: tokens4 },
      states: ['default', 'hover', 'focus', 'pressed', 'disabled', 'loading'],
      a11y: { role: 'button', minTarget: { web: '24px', ios: '44pt', android: '48dp' } },
      i18n: { expansion: '40%', rtl: 'mirror-icon-only' },
      implementations: {
        web: 'src/components/Button.tsx',
        ios: 'Sources/DesignSystem/Button.swift',
        android: 'designsystem/src/main/kotlin/designsystem/Button.kt',
      },
      fixtures: ['pseudo-long', 'pseudo-rtl', 'real-locales', 'largest-text', 'dark', 'edge-inputs'],
      file: BUTTON_FILE,
    });
  });

  it('parses the FormRow pattern fixture', () => {
    const spec = parseSpec(FORM_ROW, 'specs/patterns/form-row.md');
    expect(spec.kind).toBe('pattern');
    expect(spec.builtFrom).toEqual(['TextField']);
    expect(spec.platforms).toEqual(['web']);
    expect(spec.a11y?.role).toBeUndefined();
    expect(spec.a11y?.minTarget).toEqual({ web: '24px' });
  });

  it('CRLF and a leading BOM parse identically to LF', () => {
    const crlf = '\uFEFF' + BUTTON.replace(/\n/g, '\r\n');
    expect(parseSpec(crlf, BUTTON_FILE)).toEqual(parseSpec(BUTTON, BUTTON_FILE));
  });

  it('--- and ## Purpose inside ``` and ~~~ fences are ignored', () => {
    const body = (fence: string): string =>
      swap(BUTTON, '## Purpose\n\nTriggers an action; not for navigation.', `${fence}\n---\n## Purpose\n${fence}\n\n## Purpose\n\nTriggers an action; not for navigation.`);
    expect(parseSpec(body('```'), BUTTON_FILE).name).toBe('Button');
    expect(parseSpec(body('~~~'), BUTTON_FILE).name).toBe('Button');
  });

  it('a ~~~ line inside a ``` fence does not close it, and a ``` fence closes only on a ``` line at least as long', () => {
    const text = swap(
      BUTTON,
      '## Purpose\n\nTriggers an action; not for navigation.',
      '````\n~~~\n## Purpose\n```\n## Purpose\n````\n\n## Purpose\n\nTriggers an action; not for navigation.',
    );
    expect(parseSpec(text, BUTTON_FILE).name).toBe('Button');
  });

  describe('frontmatter errors', () => {
    // PR #37 review G06: a reader text names only what is built, and migrate isn't: the message says which formats this
    // version reads and names no command (the migrate hint returns with Plan 3 Task 15)
    it('rejects another format version, naming the formats this version reads', () => {
      const err = failure(swap(BUTTON, 'izzy-ds/component@1', 'izzy-ds/component@2'), BUTTON_FILE);
      expect(err.field).toBe('spec');
      expect(err.message).toBe('unsupported spec format izzy-ds/component@2; this version of izzy-ds reads izzy-ds/component@1 and izzy-ds/pattern@1');
      expect(err.message).not.toContain('migrate');
      expect('next' in err).toBe(false);
      expect(err.file).toBe(BUTTON_FILE);
    });
    it('rejects an unknown key', () => {
      expect(failure(swap(BUTTON, 'built-from:', 'built_from:')).field).toBe('built_from');
    });
    it('rejects an unknown nested key', () => {
      expect(failure(swap(BUTTON, '  role: button', '  role: button\n  label: x')).field).toBe('a11y.label');
    });
    it('reports a duplicate key with the file line', () => {
      const text = '---\nspec: izzy-ds/component@1\nname: Button\nstatus: stable\nstatus: draft\n---\n';
      const err = failure(text);
      expect(err.field).toBe('(frontmatter)');
      expect(err.line).toBe(5);
    });
    it('rejects a YAML alias', () => {
      const err = failure(swap(BUTTON, 'ios: [color', 'ios: &a [color').replace('android: [color', 'android: *a #'));
      expect(err.field).toBe('(frontmatter)');
      expect(err.message).toContain('aliases');
    });
    it('rejects a missing frontmatter', () => {
      expect(failure('# Button\n').field).toBe('(frontmatter)');
      expect(failure('---\nspec: x\n').field).toBe('(frontmatter)');
    });
    it('rejects an invalid token name', () => {
      expect(failure(swap(BUTTON, '  web: [color.action.primary', '  web: [Color.x, color.action.primary')).field).toBe('tokens.web.0');
    });
    it('requires an entry for every listed platform', () => {
      const text = swap(BUTTON, 'platforms: [web, ios, android]', 'platforms: [web, ios]').replace(/\n {2}ios: \[[^\]]*\]/, '').replace(/\n {2}android: \[[^\]]*\]/, '');
      expect(failure(text).field).toBe('tokens.ios');
    });
    it('rejects a token list for an unlisted platform', () => {
      const text = swap(BUTTON, 'platforms: [web, ios, android]', 'platforms: [web, ios]');
      expect(failure(text).field).toBe('tokens.android');
    });
    it('rejects duplicate tokens, states and platforms', () => {
      expect(failure(swap(BUTTON, 'states: [default,', 'states: [default, default,')).field).toBe('states');
      expect(failure(swap(BUTTON, 'platforms: [web, ios, android]', 'platforms: [web, web]')).field).toBe('platforms');
      expect(failure(swap(BUTTON, '  web: [color.action.primary, ', '  web: [radius.control, color.action.primary, ')).field).toBe('tokens.web');
    });
    it.each(['../x', '/etc/x', 'a\\\\b', 'a/./b'])('rejects the implementation path %s', (p) => {
      const text = swap(BUTTON, 'src/components/Button.tsx', p);
      const err = failure(text);
      expect(err.field).toBe('implementations.web');
    });
    it('rejects a min-target with the wrong unit', () => {
      expect(failure(swap(BUTTON, 'web: 24px, ios', 'web: 44pt, ios')).field).toBe('a11y.min-target.web');
    });
    it('rejects a component without a role', () => {
      expect(failure(swap(BUTTON, '  role: button\n', '')).field).toBe('a11y.role');
    });
    it('rejects a pattern with a role', () => {
      const text = swap(FORM_ROW, 'a11y:\n', 'a11y:\n  role: group\n');
      expect(failure(text, 'specs/patterns/form-row.md').field).toBe('a11y.role');
    });
    it('rejects a pattern with no built-from', () => {
      const text = swap(FORM_ROW, 'built-from: [TextField]', 'built-from: []');
      expect(failure(text, 'specs/patterns/form-row.md').field).toBe('built-from');
    });
    it('rejects a lower-case name', () => {
      expect(failure(swap(BUTTON, 'name: Button', 'name: button')).field).toBe('name');
    });
    it('rejects a name that does not match the file', () => {
      const err = failure(BUTTON, 'specs/components/btn.md');
      expect(err.field).toBe('name');
      expect(err.message).toContain('button.md');
    });
    it('requires i18n expansion and rtl', () => {
      expect(failure(swap(BUTTON, '  expansion: 40%\n', '')).field).toBe('i18n.expansion');
      expect(failure(swap(BUTTON, 'expansion: 40%', 'expansion: lots')).field).toBe('i18n.expansion');
    });
    it('rejects an unknown fixture kind and status', () => {
      expect(failure(swap(BUTTON, 'edge-inputs]', 'huge]')).field).toBe('fixtures.5');
      expect(failure(swap(BUTTON, 'status: stable', 'status: done')).field).toBe('status');
    });
  });

  describe('body errors', () => {
    it('reports missing and out-of-order sections', () => {
      const text = BUTTON.replace(/## Accessibility\n\nRole button[^\n]*\n\n/, '')
        .replace(/## Anatomy\n\n[^\n]*\n\n/, '')
        .replace('## Variants and states', '## Variants and states');
      const swapped = swap(text, '## Platform mapping', '## Anatomy\n\nA label with an optional Icon and a Spinner while loading.\n\n## Platform mapping');
      const err = failure(swapped);
      expect(err.field).toBe('sections');
      expect(err.message).toContain('missing: Accessibility');
      expect(err.message).toContain('out of order: Anatomy');
    });
    it('reports a duplicate section', () => {
      const text = swap(BUTTON, '## Anatomy', '## Purpose\n\nAgain.\n\n## Anatomy');
      const err = failure(text);
      expect(err.field).toBe('sections');
      expect(err.message).toContain('duplicate: Purpose');
    });
    it('matches headings case-insensitively and reads a curly apostrophe', () => {
      const text = swap(swap(BUTTON, '## Purpose', '## purpose'), "## Do's and don'ts", '## Do’s and don’ts');
      expect(parseSpec(text, BUTTON_FILE).name).toBe('Button');
    });
    it('reports an empty section when only a comment is left', () => {
      const text = swap(BUTTON, 'Triggers an action; not for navigation.', '<!-- guidance\nonly -->');
      const err = failure(text);
      expect(err.message).toContain('empty: Purpose');
    });
    it('requires every state to be named', () => {
      const err = failure(swap(BUTTON, 'The default, hover, focus, pressed, disabled and loading states.', 'The default, hover, focus, pressed and disabled states.'));
      expect(err.field).toBe('sections');
      expect(err.message).toContain("doesn't mention: loading");
    });
    it('matches a state as a whole word only', () => {
      const err = failure(swap(BUTTON, 'and loading states', 'and unloading states'));
      expect(err.message).toContain("doesn't mention: loading");
    });
    it('requires Anatomy to name every built-from entry', () => {
      const err = failure(swap(BUTTON, 'an optional Icon and', 'an optional glyph and'));
      expect(err.message).toContain("doesn't mention: Icon");
    });
    it('reports only the first failing rule', () => {
      const text = swap(swap(BUTTON, '## Accessibility', '## Access'), 'optional Icon', 'optional glyph');
      const err = failure(text);
      expect(err.message).toBe('missing: Accessibility');
    });
  });
});

describe('templates', () => {
  const fill = (text: string): string =>
    text
      .replaceAll('__NAME__', 'Sample')
      .replaceAll('__ROLE__', 'button')
      .replaceAll('__COMPONENT__', 'Other')
      .replaceAll('__WEB_IMPLEMENTATION__', 'src/Sample.tsx')
      .replaceAll('__IOS_IMPLEMENTATION__', 'Sources/Sample.swift')
      .replaceAll('__ANDROID_IMPLEMENTATION__', 'app/Sample.kt');
  const emptyAll = REQUIRED_SECTIONS.map((s) => `empty: ${s}`).join('; ');

  it.each([
    ['component', 'specs/components/sample.md'],
    ['pattern', 'specs/patterns/sample.md'],
  ])('the raw %s template is rejected for its unreplaced placeholders', (kind, file) => {
    const err = failure(read(`../templates/specs/${kind}.md`), file);
    expect(err.field).toBe('name');
    expect(err.message).toBe('template placeholder not replaced');
  });

  it.each([
    ['component', 'specs/components/sample.md'],
    ['pattern', 'specs/patterns/sample.md'],
  ])('the filled %s template has valid frontmatter and a guidance-only body that never passes', (kind, file) => {
    const err = failure(fill(read(`../templates/specs/${kind}.md`)), file);
    expect(err.field).toBe('sections');
    expect(err.message).toBe(emptyAll);
  });

  it('marks every live example value as an example', () => {
    for (const kind of ['component', 'pattern']) {
      const lines = read(`../templates/specs/${kind}.md`).split('\n');
      for (const l of lines.filter((x) => /expansion:|rtl:|min-target:/.test(x))) expect(l).toContain('example value');
    }
  });
});

describe('fix round 1', () => {
  const withStates = (states: string, prose: string): string =>
    swap(swap(BUTTON, 'states: [default, hover, focus, pressed, disabled, loading]', `states: [${states}]`), 'The default, hover, focus, pressed, disabled and loading states.', prose);

  it('a hyphenated state does not satisfy its prefix state', () => {
    const err = failure(withStates('default, focus, focus-visible', 'The default and focus-visible states.'));
    expect(err.message).toBe("doesn't mention: focus");
  });
  it('names both the prefix and the hyphenated state', () => {
    expect(parseSpec(withStates('default, focus, focus-visible', 'The default, focus and focus-visible states.'), BUTTON_FILE).states).toEqual(['default', 'focus', 'focus-visible']);
  });
  it('pre-loading does not satisfy loading', () => {
    const err = failure(swap(BUTTON, 'and loading states', 'and pre-loading states'));
    expect(err.message).toBe("doesn't mention: loading");
  });
  it('rejects a placeholder left in any value, naming the field', () => {
    const err = failure(swap(BUTTON, 'src/components/Button.tsx', '__WEB_IMPLEMENTATION__'));
    expect(err.field).toBe('implementations.web');
    expect(err.message).toBe('template placeholder not replaced');
  });
  it('ignores headings inside HTML comments', () => {
    const text = swap(BUTTON, '## Purpose\n', '<!--\n## Purpose\n## Anatomy\n-->\n## Purpose\n');
    expect(parseSpec(text, BUTTON_FILE).name).toBe('Button');
    const one = swap(BUTTON, '## Purpose\n\nTriggers', '<!-- ## Purpose -->\n## Purpose\n\nTriggers');
    expect(parseSpec(one, BUTTON_FILE).name).toBe('Button');
    // a line that closes one comment and opens the next
    const reopened = swap(BUTTON, '## Purpose\n', '<!--\nnote\n--> then <!--\n## Purpose\n## Anatomy\n-->\n## Purpose\n');
    expect(parseSpec(reopened, BUTTON_FILE).name).toBe('Button');
  });
  it('a YAML error message has no " at line" suffix', () => {
    const err = failure('---\nspec: izzy-ds/component@1\nname: Button\nstatus: stable\nstatus: draft\n---\n');
    expect(err.message).not.toMatch(/ at line/);
    expect(err.message).not.toMatch(/column/);
  });
  it('reports the same line for CRLF input', () => {
    const err = failure('---\r\nspec: izzy-ds/component@1\r\nname: Button\r\nstatus: stable\r\nstatus: draft\r\n---\r\n');
    expect(err.line).toBe(5);
  });
});
