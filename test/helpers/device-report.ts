// The JUnit report Gradle writes of a connected run on one device: which test classes ran, how many of their tests passed,
// and which failed with what message.
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';

export interface DeviceClass {
  name: string;
  tests: number;
  passed: number; // neither skipped, nor failed, nor ended by an error
}

const attribute = (attributes: string, name: string): string | undefined => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attributes)?.slice(1).find((v) => v !== undefined);

interface Case {
  of: string;
  name: string;
  ended: 'passed' | 'skipped' | 'failure' | 'error';
  message: string;
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
const unescape = (xml: string) => xml.replace(/&(?:#(\d+)|#x([\da-f]+)|(lt|gt|quot|apos|amp));/gi, (_, dec?: string, hex?: string, name?: string) =>
  name !== undefined ? ENTITIES[name.toLowerCase()]! : String.fromCodePoint(dec !== undefined ? Number(dec) : parseInt(hex!, 16)));
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Every test case of the report `xml`. Throws, naming what is not as expected, when it is not a report of that form. */
function deviceCases(xml: string): Case[] {
  const odd = (what: string) => new Error(`the device's test report is not the JUnit XML this test reads: ${what}`);
  const text = xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, raw?: string) => escape(raw ?? ''));
  if (!/^\s*(?:<\?xml[^>]*\?>)?\s*<testsuites?\b/.test(text) || !/<\/testsuites?>\s*$/.test(text)) throw odd('its root is no <testsuite> or <testsuites>, or it is cut');
  const suites = [...text.matchAll(/<testsuite\b([^>]*)>/g)].map((m) => attribute(m[1]!, 'tests'));
  if (suites.length === 0) throw odd('it has no <testsuite>');
  if (suites.some((n) => n === undefined || !/^\d+$/.test(n))) throw odd('a <testsuite> does not say its number of tests');
  const cases = [...text.matchAll(/<testcase\b((?:"[^"]*"|'[^']*'|[^>"'])*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map((m) => {
    const end = /<(skipped|failure|error)\b((?:"[^"]*"|'[^']*'|[^>"'])*?)(?:\/>|>([\s\S]*?)<\/\1>)/.exec(m[2] ?? '');
    return {
      of: attribute(m[1]!, 'classname'),
      name: unescape(attribute(m[1]!, 'name') ?? '(no name)'),
      ended: (end?.[1] ?? 'passed') as Case['ended'],
      message: unescape((end?.[3] ?? '').trim() || (attribute(end?.[2] ?? '', 'message') ?? '')),
    };
  });
  if (cases.some((c) => c.of === undefined)) throw odd('a <testcase> does not name its class');
  const said = suites.reduce((n, t) => n + Number(t), 0);
  if (said !== cases.length) throw odd(`it says ${said} tests and has ${cases.length} <testcase>`);
  return cases as Case[];
}

const byClass = (cases: Case[]): DeviceClass[] => [...new Set(cases.map((c) => c.of))].map((name) => {
  const own = cases.filter((c) => c.of === name);
  return { name, tests: own.length, passed: own.filter((c) => c.ended === 'passed').length };
});

/**
 * The classes in the report `xml`. Throws when it is not a report of the form read here: a class missing from what was read
 * is then never the report's form.
 */
export const deviceClasses = (xml: string): DeviceClass[] => byClass(deviceCases(xml));

const MESSAGE_LINES = 12;
const MESSAGE_CHARS = 3000;
const END_LINES = 60; // of the device's log, and of Gradle's lines about the instrumentation

const indented = (lines: string[]) => lines.map((l) => `    ${l}`).join('\n');
const lastLines = (text: string) => text.split('\n').filter((l) => l.trim() !== '').slice(-END_LINES);

/**
 * What failed in a connected run whose reports are in the folder `reports` (issue #237: Gradle names no test): each test
 * that did not pass, with its class and the first lines of its message. With no report, or none with a failed test, the
 * run broke off: then what `gradle`, its output, says about the instrumentation, and the end of `logcat`, the device's log.
 */
export function connectedFailure(reports: string, gradle: string, logcat: string): string {
  const files = globSync('**/TEST-*.xml', { cwd: reports }).sort();
  const failed: string[] = [];
  const none: string[] = files.length === 0 ? ['there is no TEST-*.xml in the report folder'] : [];
  for (const file of files) {
    try {
      const cases = deviceCases(readFileSync(path.join(reports, file), 'utf8'));
      const bad = cases.filter((c) => c.ended === 'failure' || c.ended === 'error');
      if (bad.length === 0) none.push(`${file} has no failed test among its ${cases.length} (${byClass(cases).map((c) => `${c.name}: ${c.passed} of ${c.tests} passed`).join('; ')})`);
      else failed.push(`${file}: ${bad.length} of ${cases.length} tests failed`, ...bad.map((c) => `  ${c.of} > ${c.name}: ${c.ended}\n${indented(c.message.slice(0, MESSAGE_CHARS).split('\n').slice(0, MESSAGE_LINES))}`));
    } catch (e) {
      none.push(`${file}: ${(e as Error).message}`);
    }
  }
  const lines = ['izzy-ds device tests:', ...failed, ...none];
  if (failed.length > 0) return lines.join('\n');
  const about = lastLines(gradle).filter((l) => /instrumentation|test run|starting \d+ tests|crash|connected\w*AndroidTest|INSTALL_|device|emulator|\badb\b/i.test(l));
  return [
    ...lines,
    'no report names a failed test: the run broke off',
    about.length === 0 ? 'Gradle says nothing about the instrumentation' : `what Gradle says about the instrumentation:\n${indented(about)}`,
    logcat.trim() === '' ? 'the device gave no log' : `the end of the device's log:\n${indented(lastLines(logcat))}`,
  ].join('\n');
}
