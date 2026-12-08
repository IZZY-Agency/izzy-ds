// The Android resource XML reader shared by the adoption scan (scan.ts) and the copy rules (copy.ts): fast-xml-parser in
// document order, every element with its attributes and its start offset, values read as written (no type coercion, no
// trimming), so a caller reports the element's own line and the text exactly as the file holds it.
import { XMLParser } from 'fast-xml-parser';

// preserveOrder keeps each element with its attributes (':@') and, with captureMetaData, its start offset; comments are dropped
export const RES_PARSER = new XMLParser({
  preserveOrder: true,
  captureMetaData: true,
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
});
const META = XMLParser.getMetaDataSymbol();
export type XmlNode = Record<string, unknown>;

export const childrenOf = (node: XmlNode, tag: string): XmlNode[] => (Array.isArray(node[tag]) ? (node[tag] as XmlNode[]) : []);
export const tagOf = (node: XmlNode): string | undefined => Object.keys(node).find((k) => k !== ':@' && k !== '#text');
export const attrsOf = (node: XmlNode): Record<string, string> => (node[':@'] ?? {}) as Record<string, string>;
export const startOf = (node: XmlNode): number => ((node as Record<symbol, { startIndex?: number } | undefined>)[META as symbol]?.startIndex ?? 0);

/** The element's text, or null when it holds a child element (not a plain value). */
export function textOf(children: XmlNode[]): string | null {
  let text = '';
  for (const c of children) {
    if (typeof c['#text'] !== 'string') return null;
    text += c['#text'];
  }
  return text.trim();
}

/** The whole text content of the children, the text inside nested elements (`<b>`, `<xliff:g>`) included, untrimmed. */
export function deepTextOf(children: XmlNode[]): string {
  let text = '';
  for (const c of children) {
    if (typeof c['#text'] === 'string') text += c['#text'];
    else {
      const tag = tagOf(c);
      if (tag !== undefined) text += deepTextOf(childrenOf(c, tag));
    }
  }
  return text;
}

// The copy rules' reader: entities are left as written (processEntities false), so each text node is decoded exactly
// once here, numeric references included (fast-xml-parser decodes only the named ones), and CDATA comes apart from text
// (cdataPropName), so a reference inside it stays literal. scan.ts keeps RES_PARSER.
export const RES_TEXT_PARSER = new XMLParser({
  preserveOrder: true,
  captureMetaData: true,
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  processEntities: false,
  cdataPropName: '#cdata',
});

// A Map: a name an object inherits (`&constructor;`) is not one of them.
const PREDEFINED = new Map([['lt', '<'], ['gt', '>'], ['amp', '&'], ['quot', '"'], ['apos', "'"]]);

/** XML text with its references decoded once: the five predefined entities and `&#N;` / `&#xH;`. Throws on any other. */
export function decodeXmlText(raw: string): string {
  return raw.replace(/&([^;&\s]*);?/g, (whole, ref: string) => {
    if (!whole.endsWith(';')) throw new Error(`a bare "&" (${JSON.stringify(whole)}) is not a reference`);
    const num = /^#(?:x([0-9A-Fa-f]+)|([0-9]+))$/.exec(ref);
    if (num) {
      const cp = num[1] !== undefined ? parseInt(num[1], 16) : parseInt(num[2]!, 10);
      if (!(cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff))) {
        throw new Error(`${whole} is not a character XML allows`);
      }
      return String.fromCodePoint(cp);
    }
    const named = PREDEFINED.get(ref);
    if (named === undefined) throw new Error(`${whole} is an undefined entity`);
    return named;
  });
}

/** deepTextOf for RES_TEXT_PARSER's tree: text decoded with decodeXmlText, CDATA as written. */
export function decodedTextOf(children: XmlNode[]): string {
  let text = '';
  for (const c of children) {
    if (typeof c['#text'] === 'string') text += decodeXmlText(c['#text']);
    else if (Array.isArray(c['#cdata'])) text += (c['#cdata'] as XmlNode[]).map((t) => (typeof t['#text'] === 'string' ? t['#text'] : '')).join('');
    else {
      const tag = tagOf(c);
      if (tag !== undefined && !tag.startsWith('?')) text += decodedTextOf(childrenOf(c, tag));
    }
  }
  return text;
}
