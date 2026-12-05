// Test inputs: a failure message in the exact shape addon-a11y's matcher prints it. The installed
// @storybook/addon-a11y 10.6.x bundles vitest-axe's toHaveNoViolations (dist/_browser-chunks/matchers-*.js): a block per
// violation and node, `Expected the HTML found at $('<target>') to have no violations:`, the node's HTML in grey, `Received:`,
// the violation as pretty-format prints a string (quoted, `"` and `\` escaped) in red, the fix summary in yellow, and
// the help URL in blue; blocks of one violation joined by a blank line, violations by a line of eight U+2500. chalk wraps
// each line of a coloured text in its own codes. Vitest adds `Error: ` before the message and the stack after it.

export interface MatcherViolation {
  id: string;
  help: string;
  nodes: { target: string; html: string }[];
  url?: string;
}

const paint = (code: number, text: string): string => text.split('\n').map((l) => `\u001b[${code}m${l}\u001b[39m`).join('\n');
const quoted = (text: string): string => `"${text.replace(/["\\]/g, '\\$&')}"`;
const HINT = '\u001b[2mexpect(\u001b[22m\u001b[31mreceived\u001b[39m\u001b[2m).toHaveNoViolations(\u001b[22m\u001b[32mexpected\u001b[39m\u001b[2m)\u001b[22m';
const BREAK = '\n\n';

export function matcherMessage(violations: MatcherViolation[]): string {
  const blocks = violations.map((v) => v.nodes.map((n) =>
    `Expected the HTML found at $('${n.target}') to have no violations:` + BREAK + paint(90, n.html) + BREAK + 'Received:' + BREAK +
    paint(31, quoted(`${v.help} (${v.id})`)) + BREAK + paint(33, 'Fix any of the following:\n  test input') + BREAK +
    (v.url === undefined ? '' : `You can find more information on this issue here: \n${paint(34, v.url)}`)).join(BREAK));
  return `Error: ${HINT}${BREAK}${blocks.join(`${BREAK}${'\u2500'.repeat(8)}${BREAK}`)}\n    at Proxy.expectWrapper (http://localhost:63315/x.js:1:1)`;
}

export const CONTRAST = 'Elements must meet minimum color contrast ratio thresholds';
export const CONTRAST_URL = 'https://dequeuniversity.com/rules/axe/4.14/color-contrast?application=axeAPI';
