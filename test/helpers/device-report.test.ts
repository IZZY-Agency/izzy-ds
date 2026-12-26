import { describe, expect, it } from 'vitest';
import { deviceClasses } from './device-report.js';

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
