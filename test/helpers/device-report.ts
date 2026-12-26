// The JUnit report Gradle writes of a connected run on one device: which test classes ran, and how many of their tests.
export interface DeviceClass {
  name: string;
  tests: number;
  passed: number; // neither skipped, nor failed, nor ended by an error
}

const attribute = (attributes: string, name: string): string | undefined => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attributes)?.slice(1).find((v) => v !== undefined);

/**
 * The classes in the report `xml`. Throws, naming what is not as expected, when it is not a report of that form: a class
 * missing from what was read is then never the report's form.
 */
export function deviceClasses(xml: string): DeviceClass[] {
  const odd = (what: string) => new Error(`the device's test report is not the JUnit XML this test reads: ${what}`);
  const text = xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  if (!/^\s*(?:<\?xml[^>]*\?>)?\s*<testsuites?\b/.test(text) || !/<\/testsuites?>\s*$/.test(text)) throw odd('its root is no <testsuite> or <testsuites>, or it is cut');
  const suites = [...text.matchAll(/<testsuite\b([^>]*)>/g)].map((m) => attribute(m[1]!, 'tests'));
  if (suites.length === 0) throw odd('it has no <testsuite>');
  if (suites.some((n) => n === undefined || !/^\d+$/.test(n))) throw odd('a <testsuite> does not say its number of tests');
  const cases = [...text.matchAll(/<testcase\b((?:"[^"]*"|'[^']*'|[^>"'])*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map((m) => ({ of: attribute(m[1]!, 'classname'), passed: !/<(?:skipped|failure|error)\b/.test(m[2] ?? '') }));
  if (cases.some((c) => c.of === undefined)) throw odd('a <testcase> does not name its class');
  const said = suites.reduce((n, t) => n + Number(t), 0);
  if (said !== cases.length) throw odd(`it says ${said} tests and has ${cases.length} <testcase>`);
  return [...new Set(cases.map((c) => c.of!))].map((name) => {
    const own = cases.filter((c) => c.of === name);
    return { name, tests: own.length, passed: own.filter((c) => c.passed).length };
  });
}
