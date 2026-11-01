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
// The exclamation marks: ! and the inverted ¡, the fullwidth ！, ‼, ⁉, ⁈, the small ﹗ and the vertical ︕.
const MARK = '[!\u00A1\uFF01\u203C\u2049\u2048\uFE57\uFE15]';
// A run of one mark, each with the U+FE0F that may follow it: `!!` is one tell, and so is `‼` U+FE0F `‼` U+FE0F;
// `¡Hola!` is two.
const MARKS = new RegExp(`(${MARK})\\uFE0F?(?:\\1\\uFE0F?)*`, 'gu');
// A mark with U+FE0F that is an RGI emoji too (`‼` or `⁉` with U+FE0F): MARKS reports it, as an exclamation mark.
const MARK_EMOJI = new RegExp(`^${MARK}\\uFE0F$`, 'u');
// A `!` that is markup, not copy: the `<!` of an HTML comment or doctype, and the `![` of a Markdown image. MARKS reads
// the text with each one replaced by a space, which is no mark and has the same length, so no offset moves.
const MARKUP_BANG = /(?<=<)!|!(?=\[)/g;

/** The tells in `text`, in text order: one per emoji sequence and one per run of the same exclamation mark. */
export function copyTells(text: string): CopyTell[] {
  const tells: CopyTell[] = [];
  for (const m of text.matchAll(EMOJI)) {
    if (!MARK_EMOJI.test(m[0])) tells.push({ kind: 'emoji', index: m.index, match: m[0] });
  }
  for (const m of text.replace(MARKUP_BANG, ' ').matchAll(MARKS)) tells.push({ kind: 'exclamation', index: m.index, match: m[0] });
  return tells.sort((a, b) => a.index - b.index);
}

/**
 * The finding message for `tells`, which are all of one kind (the tells of one string, in text order); `where` names
 * the string, such as `"/nav/home" (en)`.
 */
export function copyTellMessage(tells: CopyTell[], where: string): string {
  const kind = tells[0]?.kind;
  if (kind === undefined || tells.some((t) => t.kind !== kind)) throw new Error('copyTellMessage needs at least one tell, all of one kind');
  const n = tells.length;
  const list = tells.map((t) => `"${t.match}"`).join(', ');
  if (kind === 'emoji') {
    return n === 1
      ? `${where} has an emoji (${list}): say it in words, or use an icon from the project's icon set`
      : `${where} has ${n} emoji (${list}): say them in words, or use icons from the project's icon set`;
  }
  return n === 1 ? `${where} has an exclamation mark (${list}): state it plainly` : `${where} has ${n} exclamation marks (${list}): state them plainly`;
}
