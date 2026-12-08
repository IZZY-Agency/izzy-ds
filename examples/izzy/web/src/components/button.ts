// Button's element, from its props: a native <button> without `href`, a link with one. `disabled` and `loading` belong
// to the native button only: a link stays followable, so a disabled or loading link would be a lie. The build refuses it.
export interface ButtonElementProps {
  href?: string | undefined;
  disabled?: boolean | undefined;
  loading?: boolean | undefined;
}

export function buttonElement(p: ButtonElementProps): 'a' | 'button' {
  if (p.href === undefined) return 'button';
  if (p.disabled === true || p.loading === true) {
    throw new Error(`Button: disabled and loading belong to the native button; a link (href) cannot be disabled or loading (href ${p.href})`);
  }
  return 'a';
}
