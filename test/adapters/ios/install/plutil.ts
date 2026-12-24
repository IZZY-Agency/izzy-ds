// Apple's own reader of the old-style property list as a test judge (review H01, H21): `plutil -convert xml1` reads a
// project file from stdin and either refuses it or writes its graph as XML, which this helper turns into the plain
// shape plist.ts's graph has (strings, arrays, dictionaries, data as `<hex>`). macOS only: callers skip elsewhere.
import { spawnSync } from 'node:child_process';
import { XMLParser } from 'fast-xml-parser';
import { expect } from 'vitest';
import { readPlist, type PlistNode } from '../../../../src/adapters/ios/install/plist.js';
import { canRun } from '../../../helpers/mac-only.js';

export const onMac = canRun(process.platform === 'darwin', 'this is no Mac');
const DEVELOPER_DIR = '/Applications/Xcode.app/Contents/Developer';

type Plain = string | Plain[] | { [k: string]: Plain };
type XmlNode = Record<string, unknown> & { ':@'?: unknown };

/** What plutil makes of `text`: its graph, or its refusal. */
export function plutil(text: string): { ok: true; graph: Plain } | { ok: false; message: string } {
  const r = spawnSync('plutil', ['-convert', 'xml1', '-o', '-', '-'], { input: Buffer.from(text, 'utf8'), env: { ...process.env, DEVELOPER_DIR }, maxBuffer: 1 << 30 });
  if (r.status !== 0) return { ok: false, message: `${r.stderr.toString()}${r.stdout.toString()}`.trim() };
  const doc = new XMLParser({ preserveOrder: true, ignoreAttributes: true, parseTagValue: false, trimValues: false, processEntities: true }).parse(r.stdout.toString()) as XmlNode[];
  const plist = doc.find((n) => 'plist' in n)!.plist as XmlNode[];
  return { ok: true, graph: fromXml(plist.find((n) => tagOf(n) !== '#text')!) };
}

const tagOf = (n: XmlNode) => Object.keys(n).find((k) => k !== ':@')!;
const textOf = (children: XmlNode[]) => children.map((c) => String(c['#text'] ?? '')).join('');

function fromXml(n: XmlNode): Plain {
  const tag = tagOf(n);
  const children = (n[tag] as XmlNode[]).filter((c) => tagOf(c) !== '#text' || tag === 'string' || tag === 'key' || tag === 'data');
  if (tag === 'string') return textOf(children);
  if (tag === 'data') return `<${Buffer.from(textOf(children).replace(/\s+/g, ''), 'base64').toString('hex')}>`;
  if (tag === 'array') return children.map(fromXml);
  if (tag === 'dict') {
    const out: Record<string, Plain> = {};
    for (let i = 0; i + 1 < children.length; i += 2) out[textOf(children[i]![tagOf(children[i]!)] as XmlNode[])] = fromXml(children[i + 1]!);
    return out;
  }
  throw new Error(`plutil wrote a <${tag}>, which an old-style plist does not hold`);
}

/** plist.ts's graph in the same plain shape. */
export function kitGraph(n: PlistNode): Plain {
  if (n.kind === 'string') return n.value;
  if (n.kind === 'data') return `<${n.hex}>`;
  if (n.kind === 'array') return n.items.map(kitGraph);
  return Object.fromEntries(n.entries.map((e) => [e.key.value, kitGraph(e.value)]));
}

/** The kit's reader and plutil agree: both accept with the same graph, or both refuse. Returns whether they accepted. */
export function expectSameVerdict(text: string, label: string): boolean {
  const apple = plutil(text);
  let kit: { ok: true; graph: Plain } | { ok: false; message: string };
  try {
    kit = { ok: true, graph: kitGraph(readPlist(text, label)) };
  } catch (err) {
    kit = { ok: false, message: (err as Error).message };
  }
  expect({ label, accepts: kit.ok }, `${label}: plutil ${apple.ok ? 'accepts' : `refuses (${apple.message})`}, the kit ${kit.ok ? 'accepts' : `refuses (${kit.message})`}`).toEqual({ label, accepts: apple.ok });
  if (apple.ok && kit.ok) expect(kit.graph, label).toEqual(apple.graph);
  return apple.ok;
}

/** An edited project file passes Apple's reader, with the graph the kit's reader gives. */
export function expectPlutilAccepts(text: string, label = 'edited project file'): void {
  expect(expectSameVerdict(text, label), `${label} must pass plutil`).toBe(true);
}
