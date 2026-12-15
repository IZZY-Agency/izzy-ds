// Review L05: a character a reader can't see, or can't tell from a plain space, in a name izzy-ds hands to a tool (the
// Xcode container and scheme of `xcodebuild -resolvePackageDependencies`). A plan's reader approves the command by reading
// it, so such a name is refused where it is typed (the run allowlist) and where it is derived (the iOS install).
// The classes: Cc, Cf, Co, Cs, Cn, Zl, Zp, every Zs but U+0020, and the other default-ignorable code points.
const UNSEEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
const SPACE = /\p{Zs}/u;

/** The first such character of `s` as `U+XXXX`, or undefined. One pass over its code points. */
export function invisibleCodePoint(s: string): string | undefined {
  for (const c of s) {
    if (UNSEEN.test(c) || (c !== ' ' && SPACE.test(c))) return `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return undefined;
}
