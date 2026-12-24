// Attributes of an Android manifest read by namespace, never by the prefix a file happens to use.
import { AndroidInstallError } from './install-io.js';
import { attrsOf, startOf, type XmlNode } from './res-xml.js';

export const ANDROID_NS = 'http://schemas.android.com/apk/res/android';
export const TOOLS_NS = 'http://schemas.android.com/tools';

export const lineOf = (text: string, offset: number): number => text.slice(0, offset).split('\n').length;

// The namespace bindings in scope at an element: its parent's, then its own xmlns:<prefix> attributes.
export type Scope = ReadonlyMap<string, string>;
export function scopeOf(n: XmlNode, parent: Scope): Scope {
  const own = Object.entries(attrsOf(n)).filter(([k]) => k.startsWith('xmlns:'));
  if (own.length === 0) return parent;
  const s = new Map(parent);
  for (const [k, v] of own) s.set(k.slice('xmlns:'.length), v);
  return s;
}

// The value of the attribute `local` of namespace `ns` on an element, matched by the bindings in scope there (an attribute
// without a prefix is in no namespace). Two attributes resolving to the same name are not namespace-well-formed XML.
export function nsAttr(file: string, text: string, n: XmlNode, scope: Scope, ns: string, local: string): string | undefined {
  const hits = Object.entries(attrsOf(n)).filter(([k]) => {
    const i = k.indexOf(':');
    return i > 0 && k.slice(0, i) !== 'xmlns' && k.slice(i + 1) === local && scope.get(k.slice(0, i)) === ns;
  });
  if (hits.length > 1) {
    throw new AndroidInstallError(file, `${file}, line ${lineOf(text, startOf(n))}: ${hits.map(([k]) => k).join(' and ')} name the same attribute (${ns} ${local}), which XML namespaces do not allow. Keep one, then run the install again.`);
  }
  return hits[0]?.[1];
}
