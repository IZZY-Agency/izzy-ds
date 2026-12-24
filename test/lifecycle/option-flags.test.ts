// `--option <platform>.<key>=<value>` of init --scaffold and adopt --import/--home (issue #143): the form, the platform,
// the key and the value, each checked against the real adapters' options schemas before anything is planned.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { adapters } from '../../src/adapters/index.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { checkOptionFlags, parseOptionFlags, withOption } from '../../src/lifecycle/option-flags.js';

const refusal = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(PlanError);
    return (e as Error).message;
  }
  throw new Error('expected a refusal');
};
const checked = (texts: string[], chosen: ('web' | 'ios' | 'android')[] = ['android', 'ios']) => checkOptionFlags(parseOptionFlags(texts), chosen, adapters);

describe('parseOptionFlags: the form', () => {
  it('splits at the first "." and the first "=", so a value may hold both', () => {
    expect(parseOptionFlags(['android.module=:app', 'ios.project=Apps/My.App.xcodeproj', 'android.javaHome=/opt/a=b'])).toEqual([
      { text: 'android.module=:app', platform: 'android', key: 'module', value: ':app' },
      { text: 'ios.project=Apps/My.App.xcodeproj', platform: 'ios', key: 'project', value: 'Apps/My.App.xcodeproj' },
      { text: 'android.javaHome=/opt/a=b', platform: 'android', key: 'javaHome', value: '/opt/a=b' },
    ]);
  });

  it.each(['android', 'android.module', '.module=:app', 'android.=:app', 'android=x.y', 'module=:app'])('refuses %j, naming the form', (text) => {
    expect(refusal(() => parseOptionFlags([text]))).toBe(
      `--option ${JSON.stringify(text)} is not <platform>.<key>=<value> (for example --option android.module=:app); the platform and the key are split at the first "." and the first "="`,
    );
  });

  // review codex-1 #4: a placeholder a refusal printed, pasted without the developer's own value, is refused by its form
  it.each([
    ['android.gradleRoot=<folder>', '<folder>'],
    ['ios.project=<path>.xcodeproj', '<path>.xcodeproj'],
  ])('refuses the placeholder in %j', (text, value) => {
    expect(refusal(() => parseOptionFlags([text]))).toBe(
      `--option ${text}: ${value} is a placeholder from a command izzy-ds printed; put your own value in its place (the refusal that printed it says what the value is)`,
    );
  });

  it('keeps one of the same option given twice with the same value, and refuses two values for one key', () => {
    expect(parseOptionFlags(['android.module=:app', 'android.module=:app'])).toEqual([{ text: 'android.module=:app', platform: 'android', key: 'module', value: ':app' }]);
    expect(refusal(() => parseOptionFlags(['android.module=:app', 'ios.appTarget=A', 'android.module=:demo']))).toBe(
      '--option android.module=:app and --option android.module=:demo give platforms.android.options.module two values; give it once',
    );
  });
});

describe('checkOptionFlags: the platform, the key and the value', () => {
  it('types each value by its key in the schema: a string as given, a boolean from true/false, a number from digits', () => {
    const got = checked(['android.module=:app', 'android.composeRules=true', 'android.a11yFailOn=error', 'ios.appTarget=true']);
    expect(got).toEqual(new Map([['android', { module: ':app', composeRules: true, a11yFailOn: 'error' }], ['ios', { appTarget: 'true' }]]));
  });

  it('refuses a platform this run does not set up', () => {
    expect(refusal(() => checked(['ios.appTarget=MyApp'], ['android']))).toBe('--option ios.appTarget=MyApp: this run sets up android, not ios');
    expect(refusal(() => checked(['androd.module=:app'], ['android', 'web']))).toBe('--option androd.module=:app: this run sets up android, web, not androd');
    expect(refusal(() => checked(['android.module=:app'], []))).toBe('--option android.module=:app: this run sets up no platform, not android');
  });

  it("refuses a key the adapter's options schema does not have, naming the ones it takes", () => {
    expect(refusal(() => checked(['android.modul=:app']))).toBe(
      '--option android.modul=:app: the android adapter has no option "modul"; --option takes gradleRoot, module, variant, composeRules, composeLints, a11yFailOn, gradleCache, javaHome',
    );
  });

  it('refuses a list or an object, naming the config key to edit after the setup', () => {
    expect(refusal(() => checked(['android.brands=acme']))).toBe(
      '--option android.brands=acme: platforms.android.options.brands is a list, which --option does not take in this version; set up without it, then edit platforms.android.options.brands in .izzy-ds/config.json',
    );
    expect(refusal(() => checked(['android.timeouts.gradleMinutes=50']))).toBe(
      '--option android.timeouts.gradleMinutes=50: platforms.android.options.timeouts is an object, which --option does not take in this version; set up without it, then edit platforms.android.options.timeouts in .izzy-ds/config.json',
    );
    expect(refusal(() => checked(['ios.catalogBuilds=App']))).toBe(
      '--option ios.catalogBuilds=App: platforms.ios.options.catalogBuilds is a list, which --option does not take in this version; set up without it, then edit platforms.ios.options.catalogBuilds in .izzy-ds/config.json',
    );
  });

  it('reads a number from digits (no real adapter has a number option at the top level today: a test schema)', () => {
    // a test input: a web adapter whose options schema has one number key
    const stub = [{ ...adapters.find((a) => a.platform === 'web')!, optionsSchema: z.strictObject({ port: z.number().int().positive().default(1) }) }];
    expect(checkOptionFlags(parseOptionFlags(['web.port=8080']), ['web'], stub)).toEqual(new Map([['web', { port: 8080 }]]));
    expect(refusal(() => checkOptionFlags(parseOptionFlags(['web.port=80a']), ['web'], stub))).toBe('--option web.port=80a: platforms.web.options.port is a number, written in digits');
    expect(refusal(() => checkOptionFlags(parseOptionFlags(['web.port=0']), ['web'], stub))).toBe('--option web.port=0: platforms.web.options.port: Too small: expected number to be >0');
  });

  it('refuses a boolean it cannot read, and a dotted key under a string option', () => {
    expect(refusal(() => checked(['android.composeLints=yes']))).toBe('--option android.composeLints=yes: platforms.android.options.composeLints is true or false');
    expect(refusal(() => checked(['android.module.x=:app']))).toBe('--option android.module.x=:app: the android adapter has no option "module.x"');
  });

  it("refuses a value the schema refuses, with the schema's own message", () => {
    expect(refusal(() => checked(['android.module=']))).toBe('--option android.module=: platforms.android.options.module: Too small: expected string to have >=1 characters');
    expect(refusal(() => checked(['android.a11yFailOn=fatal']))).toBe('--option android.a11yFailOn=fatal: platforms.android.options.a11yFailOn: Invalid option: expected one of "error"|"warning"');
    expect(refusal(() => checked(['android.gradleCache=external']))).toBe('--option android.gradleCache=external: platforms.android.options.gradleCache: Invalid option: expected one of "basic"|"enhanced"');
    expect(refusal(() => checked(['ios.project=App']))).toBe('--option ios.project=App: platforms.ios.options.project: must end with ".xcodeproj"');
  });
});

describe('withOption: the retry of a refusal that names an option', () => {
  it('adds the option, in place of one given for the same key', () => {
    expect(withOption(['ios.appTarget=A', 'android.module=:lib'], 'android', 'module', ':app')).toEqual(['ios.appTarget=A', 'android.module=:app']);
    expect(withOption(undefined, 'ios', 'appTarget', 'MyApp')).toEqual(['ios.appTarget=MyApp']);
  });
});
