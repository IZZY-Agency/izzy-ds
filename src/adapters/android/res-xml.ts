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
