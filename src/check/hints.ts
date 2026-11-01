// The one way a hint is appended to a message (the install hint, the Tailwind transition and opacity hints, the
// unsupported-file remedy, impeccable's config-ignore fix): as one sentence, `<message>; <hint>`, the message without
// its final full stop, so nothing reads `….;`.

/** `message` and `hint` as one sentence: `<message without its final full stop>; <hint>`; `message` when `hint` is ''. */
export function withHint(message: string, hint: string): string {
  if (hint === '') return message;
  return `${message.replace(/\.?\s*$/, '')}; ${hint}`;
}
