// The copy tells adopted from unslop (heydamir/unslop): emoji and exclamation marks in UI copy. One pure function that
// each platform runs on its own translation catalogs, where every UI string lives: the web adapter on its JSON catalogs
// (src/adapters/web/source/copy.ts), iOS on its String Catalogs and Android on its strings.xml (Plans 5 and 6). The
// rule names carry no platform prefix; each platform adds its own (`web/copy-emoji`, `ios/copy-emoji`, ...).

export type CopyTellKind = 'emoji' | 'exclamation';
export interface CopyTell { kind: CopyTellKind; index: number; match: string } // index: UTF-16 offset in the text

export const COPY_RULE: Record<CopyTellKind, string> = { emoji: 'copy-emoji', exclamation: 'copy-exclamation' };

// Every RGI emoji, one match per sequence: a keycap, a flag, a skin tone or a ZWJ sequence is one emoji. A symbol whose
// default presentation is text, written without U+FE0F (©, ®, ™, →, ✓, •, a bare ⚠), isn't in the set.
const EMOJI = /\p{RGI_Emoji}/gv;
// A run of one exclamation mark: !, the inverted ¡, the fullwidth ！, ‼ and ⁉. A run splits where the mark changes, so
// `!!` is one tell and `¡Hola!` two.
const MARKS = /([!¡！‼⁉])\1*/gu;
// ‼️ and ⁉️ (with U+FE0F) are RGI emoji as well: MARKS reports them, as exclamation marks.
const MARK_EMOJI = /^[‼⁉]️$/u;

/** The tells in `text`, in text order: one per emoji sequence and one per run of the same exclamation mark. */
export function copyTells(text: string): CopyTell[] {
  const tells: CopyTell[] = [];
  for (const m of text.matchAll(EMOJI)) {
    if (!MARK_EMOJI.test(m[0])) tells.push({ kind: 'emoji', index: m.index, match: m[0] });
  }
  for (const m of text.matchAll(MARKS)) tells.push({ kind: 'exclamation', index: m.index, match: m[0] });
  return tells.sort((a, b) => a.index - b.index);
}

/** The finding message for `tell`; `where` names the string, such as `"/nav/home" (en)`. */
export function copyTellMessage(tell: CopyTell, where: string): string {
  return tell.kind === 'emoji'
    ? `${where} has an emoji ("${tell.match}"): say it in words, or use an icon from the project's icon set`
    : `${where} has an exclamation mark ("${tell.match}"): state it plainly`;
}
