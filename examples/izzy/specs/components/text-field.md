---
spec: izzy-ds/component@1
name: TextField
status: stable
platforms: [web, ios, android]
built-from: []
tokens:
  web: [border.width.default, color.border.control, color.focus.ring, color.text.default, color.text.link, color.text.muted, focus.ring.offset, focus.ring.width, letter-spacing.nav, motion.duration.color, motion.easing.standard, radius.control, size.control.height, space.inset.field, space.stack.xs, typography.body, typography.label]
  ios: [border.width.default, color.border.control, color.focus.ring, color.status.error, color.text.default, color.text.link, color.text.muted, focus.ring.offset, focus.ring.width, letter-spacing.nav, motion.duration.color, radius.control, size.target.ios, space.inset.field, space.stack.xs, typography.body, typography.label]
  android: [color.border.control, color.focus.ring, color.status.error, color.surface.page, color.text.default, color.text.link, color.text.muted, focus.ring.offset, focus.ring.width, letter-spacing.nav, motion.duration.color, motion.easing.standard, radius.control, size.control.height, typography.body, typography.label]
states: [default, focus]
a11y:
  role: textbox
  min-target: { web: 24px, ios: 44pt, android: 48dp }
i18n:
  expansion: 40%
  rtl: none
implementations:
  web: web/src/components/TextField.astro
  ios: ios/IzzyExample/Components/DSTextField.swift
  android: android/app/src/main/kotlin/agency/izzy/ds/example/ui/components/DsTextField.kt
fixtures: [pseudo-long, pseudo-rtl, real-locales, largest-text, dark]
---

## Purpose

A labelled single-line input, as on izzy.agency's contact form (`.form-group`, src/styles/components.css:646-689 at b078e5c): the name and email fields. Use it for one short value; a message body needs a multi-line field this example doesn't have.

## Anatomy

A `<label>` above an `<input>`, joined by `for`/`id`, `space.stack.xs` apart.

- Label: `typography.label` at normal weight, upper case, `letter-spacing.nav`, in `color.text.link` (the site's amber label).
- Input: the full width, at least `size.control.height` (40px) tall (a floor, so larger text grows it), `space.inset.field` on each inline side, a `border.width.default` border of `color.border.control`, square corners (`radius.control`), `typography.body` in `color.text.default`. The placeholder is `color.text.muted`.

## Variants and states

- `default`: as in Anatomy.
- `focus`: the border and a `focus.ring.width` outline turn `color.focus.ring`, `focus.ring.offset` outside. The gallery forces it with `data-state="focus"`, which mirrors `:focus-visible`.

The border colour change takes `motion.duration.color` with `motion.easing.standard`; with Reduce Motion it is instant.

## Accessibility

Role `textbox`. The accessible name is the label text; the placeholder is a hint, never the name. The field takes focus in document order and shows the focus ring. The control border is `color.border.control`, at least 3:1 against the page in both appearances (WCAG 1.4.11; the site's own field border `#2e3148` was 1.54:1, owner decision 2026-10-26). The input is at least 40px tall (`a11y.min-target` 24px). The email field sets `type="email"` and `autocomplete="email"`; the name field `autocomplete="name"`. The email field is `dir="ltr"`: an address reads left to right in every locale.

iOS: the field is named by the label through VoiceOver; the visible label above it is hidden from VoiceOver, so the name is read once. The bordered box is at least `size.target.ios` high and a tap anywhere in it focuses the field. A note below the field (`typography.body`, `color.text.muted`) is replaced by an error (`color.status.error`) when there is one; a new error is announced to VoiceOver, since the field itself takes no accessibility modifier that would tie the error to it. No gallery state shows the error look yet (issue #155). The field is one line, so its prompt can be cut at the largest text sizes; the label wraps and keeps the name readable. With Reduce Motion the border and ring change instantly.

On Android, the field is named by its label; the label shows in upper case for display only. An error replaces the note under the field, and its words go to TalkBack through the field's `error` semantics alone, so they are said once; no gallery state shows the error look yet (#155). The email field and its hint are left-to-right text that starts on the left in every locale, as the web's `dir="ltr"`, with the email keyboard and the `EmailAddress` content type, so autofill offers addresses.

## Internationalisation

The label and placeholder come from `src/i18n/{locale}.json` (`contactPage.formName`, `contactPage.formNamePlaceholder`, `contactPage.formEmail`, `contactPage.formEmailPlaceholder`). The label wraps rather than truncates. In right-to-left the label and the text start on the right; nothing else flips (no icon), and the padding is inline-start and inline-end.

iOS: the label, prompt, note and error come from the String Catalog (`footer.newsletter.emailLabel`, `.placeholder`, `.note`, `.error`). The typed address reads left to right in every locale; the empty field's prompt follows the system's writing direction, which SwiftUI gives no control over, so in right-to-left it starts on the right.

## Platform mapping

Web: a native `<label>` and `<input>`.

iOS: a `Text` label above a one-line SwiftUI `TextField`, after the site's newsletter form. It is the email field only (email keyboard and content type, no capitalisation or autocorrection). The colour change eases out over `motion.duration.color`.

Android: Material's outlined text field built from its parts, a `BasicTextField` over a `TextFieldState` with `OutlinedTextFieldDefaults.decorator` and `TextFieldLabelPosition.Above`, the label above the box; a whole `OutlinedTextField` could draw the focus ring only around the label, the box and the note together. Material's own inner padding replaces `space.inset.field`. The label is `typography.label` at its token weight (700).

## Do's and don'ts

- Do give every field a visible label from the catalog.
- Do set `type` and `autocomplete` for the value the field asks for.
- Don't use the placeholder as the label: it disappears as soon as someone types.
- Don't use `color.border.divider` for the input border: at 1.54:1 it fails WCAG 1.4.11.
