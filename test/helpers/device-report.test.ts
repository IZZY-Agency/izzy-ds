import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { connectedFailure, deviceClasses } from './device-report.js';
import { tempDir } from './temp.js';

// test input, in the form AGP writes a connected run's report
const suite = (tests: number | string, ...cases: string[]) => `<?xml version='1.0' encoding='UTF-8' ?>\n<testsuite name="test input" tests="${tests}" failures="0" errors="0" skipped="0">\n  <properties />\n${cases.join('\n')}\n</testsuite>\n`;
const passed = (of: string, name = 'a') => `<testcase name="${name}" classname="${of}" time="0.1" />`;
const ended = (of: string, how: string) => `<testcase name="b[x > y]" classname="${of}" time="0.1"><${how}>a &lt;testcase&gt;</${how}></testcase>`;

describe("a connected run's report", () => {
  it('says each class once, with how many of its tests passed', () => {
    const xml = suite(5, passed('x.A'), passed('x.B'), ended('x.A', 'skipped'), ended('x.C', 'failure'), ended('x.C', 'error'));
    const classes = [{ name: 'x.A', tests: 2, passed: 1 }, { name: 'x.B', tests: 1, passed: 1 }, { name: 'x.C', tests: 2, passed: 0 }];
    expect(deviceClasses(xml)).toEqual(classes);
    expect(deviceClasses(`<testsuites>${xml.replace(/^.*\n/, '')}</testsuites>`)).toEqual(classes);
    expect(deviceClasses(suite(0))).toEqual([]);
  });

  it.each([
    ['another root', '<html></html>', /its root is no <testsuite>/],
    ['nothing', '', /its root is no <testsuite>/],
    ['a file that is cut', suite(1, passed('x.A')).slice(0, -20), /it is cut/],
    ['no suite', '<testsuites></testsuites>', /has no <testsuite>/],
    ['a suite without a number', suite('?', passed('x.A')), /does not say its number of tests/],
    ['a case without a class', suite(1, '<testcase name="a" />'), /does not name its class/],
    ['fewer cases than it says', suite(2, passed('x.A')), /says 2 tests and has 1 <testcase>/],
    ['cases in another form', suite(1, '<test classname="x.A" />'), /says 1 tests and has 0 <testcase>/],
  ])('%s is refused by what is wrong with it, not read as a class that did not run', (_what, xml, why) => {
    expect(() => deviceClasses(xml)).toThrow(why);
  });
});

// Issue #237: Gradle says "There were failing tests" and names none
describe('what a failed connected run says', () => {
  // test input: the lines Gradle prints around a connected run
  const GRADLE = "> Task :app:packageDebugAndroidTest\n> Task :app:connectedDebugAndroidTest\nStarting 156 tests on test(AVD) - 15\nTest run failed to complete. Instrumentation run failed due to Process crashed.\n> Task :app:connectedDebugAndroidTest FAILED\n73 actionable tasks: 48 executed\n";
  const LOGCAT = 'test input: the device log\nlast line of the device log';
  /** The report's folder, with these files in it as AGP lays them out. */
  const folder = (files: Record<string, string>) => {
    const dir = tempDir('izzy-ds-device-report-');
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.join(dir, 'debug'), { recursive: true });
      writeFileSync(path.join(dir, 'debug', name), text);
    }
    return dir;
  };
  const failed = (how: string, body: string, name = 'audit[Button/default a&amp;b]') => `<testcase name="${name}" classname="x.A" time="0.1">\n<${how}>${body}</${how}></testcase>`;

  it('names each failed test with its class and the first lines of its message', () => {
    const stack = ['java.lang.AssertionError: expected:&lt;1&gt; but was:&lt;2&gt;', 'second line', ...Array.from({ length: 40 }, (_, i) => `\tat x.A.frame${i}(A.kt:${i})`)].join('\n');
    const said = connectedFailure(folder({ 'TEST-a.xml': suite(3, passed('x.B', 'fine'), failed('failure', stack), failed('failure', 'another', 'b')) }), GRADLE, LOGCAT);
    expect(said).toContain('2 of 3 tests failed');
    expect(said).toContain('x.A > audit[Button/default a&b]: failure\n    java.lang.AssertionError: expected:<1> but was:<2>\n    second line\n');
    expect(said).toContain('x.A > b: failure\n    another');
    expect(said).toContain('frame0');
    expect(said).not.toContain('frame39');
    expect(said).not.toContain('fine');
    // the tests failed, and the run did not break off
    expect(said).not.toContain('Process crashed');
    expect(said).not.toContain('device log');
  });

  it('names a test that ended by an error, whose message is an attribute or raw text', () => {
    const said = connectedFailure(folder({ 'TEST-a.xml': suite(2, '<testcase name="c" classname="x.C"><error message="no &quot;window&quot;" type="E" /></testcase>', failed('error', '<![CDATA[a < b </failure>]]>', 'd')) }), GRADLE, LOGCAT);
    expect(said).toContain('2 of 2 tests failed');
    expect(said).toContain('x.C > c: error\n    no "window"');
    expect(said).toContain('x.A > d: error\n    a < b </failure>');
  });

  it('reads every report of the run', () => {
    const said = connectedFailure(folder({ 'TEST-a.xml': suite(1, failed('failure', 'one')), 'TEST-b.xml': suite(1, failed('failure', 'two', 'z')) }), GRADLE, LOGCAT);
    expect(said).toMatch(/x\.A > audit[\s\S]*x\.A > z/);
  });

  it.each([
    ['a report without a failed test', { 'TEST-a.xml': suite(2, passed('x.A'), passed('x.B')) }, 'has no failed test among its 2 (x.A: 1 of 1 passed; x.B: 1 of 1 passed)'],
    ['no report', {}, 'there is no TEST-*.xml'],
    ['a report that is cut', { 'TEST-a.xml': suite(1, passed('x.A')).slice(0, -20) }, 'it is cut'],
  ])('%s: says so, with what Gradle says of the instrumentation and the end of the device log', (_what, files, why) => {
    const said = connectedFailure(folder(files), GRADLE, LOGCAT);
    expect(said).toContain(why);
    expect(said).toContain('the run broke off');
    expect(said).toContain('Test run failed to complete. Instrumentation run failed due to Process crashed.');
    expect(said).not.toContain('packageDebugAndroidTest');
    expect(said).toContain('last line of the device log');
  });

  it('says that there is no folder, no line of Gradle about the instrumentation and no device log', () => {
    const said = connectedFailure(path.join(folder({}), 'none'), 'BUILD FAILED', '');
    expect(said).toContain('there is no TEST-*.xml');
    expect(said).toContain('Gradle says nothing about the instrumentation');
    expect(said).toContain('the device gave no log');
  });
});
