---
spec: izzy-ds/component@1
name: Button
status: stable
platforms: [web, ios, android]
built-from: []
tokens:
  web: [border.width.default, color.action.primary, color.focus.ring, color.text.link, color.text.muted, color.text.on-action, focus.ring.offset, focus.ring.width, letter-spacing.label, motion.duration.color, motion.easing.standard, radius.control, size.control.height, size.target.web, space.inline.md, space.inline.sm, space.inline.xs, typography.label]
  ios: [border.width.default, color.action.primary, color.focus.ring, color.text.link, color.text.muted, color.text.on-action, focus.ring.offset, focus.ring.width, letter-spacing.label, motion.duration.color, radius.control, size.target.ios, space.inline.md, space.inline.xs, typography.label]
  android: [color.action.primary, color.focus.ring, color.text.link, color.text.muted, color.text.on-action, focus.ring.offset, focus.ring.width, letter-spacing.label, motion.duration.color, motion.easing.standard, radius.control, size.control.height, size.target.android, space.inline.md, space.inline.xs, typography.label]
states: [default, hover, hover-secondary, focus, focus-secondary, pressed, disabled, loading]
a11y:
  role: button
  min-target: { web: 24px, ios: 44pt, android: 48dp }
i18n:
  expansion: 40%
  rtl: none
implementations:
  web: web/src/components/Button.astro
  ios: ios/IzzyExample/Components/DSButton.swift
  android: android/app/src/main/kotlin/agency/izzy/ds/example/ui/components/DsButton.kt
fixtures: [pseudo-long, pseudo-rtl, real-locales, largest-text, dark]
---

## Purpose

The action of a page: "BOOK A SCOPING CALL" on the services page, "GO HOME" and "CONTACT US" on the 404 page. It is built from izzy.agency's `.btn-primary` and `.btn-secondary` (src/styles/components.css:8-82 at b078e5c). Use it for one action per place; a plain link in running text stays a link.

## Anatomy

One element: a `<button>` (type `button` or `submit`), or an `<a>` when it has an `href`. `disabled` and `loading` belong to the native button only: a link stays followable, so the component refuses `href` together with either at build time ("Button: disabled and loading belong to the native button; a link (href) cannot be disabled or loading"). Its text is the label the caller passes, from the translation catalog. Two variants:

- `primary`: a filled block, `color.action.primary` behind `color.text.on-action`, `size.control.height` (40px) tall, `space.inline.md` on each inline side and `space.inline.xs` above and below, so a label that wraps stays centred and off the edges, `typography.label` in upper case with `letter-spacing.label`, square corners (`radius.control`), and a transparent `border.width.default` border that forced-colours mode draws as the control's edge.
- `secondary`: text in `color.text.muted` with a `border.width.default` underline in the current colour, at least `size.target.web` in each direction.

## Variants and states

- `default`: as in Anatomy; the gallery shows both variants.
- `hover`: the primary at 0.88 opacity (the site's `.btn-primary:hover`). The gallery forces it on the primary alone with `data-state="hover"`, which mirrors `:hover`.
- `hover-secondary`: the secondary in `color.text.link`, forced on the secondary alone.
- `focus`: the focus ring on the primary, `focus.ring.width` of `color.focus.ring`, `focus.ring.offset` outside (the site's `:focus-visible`, base.css:45-48). Forced with `data-state="focus"` on one control, as the keyboard focuses one at a time.
- `focus-secondary`: the same ring on the secondary alone.
- `pressed`: the primary scaled to 0.97 (the site's `.btn-primary:active`). Forced with `data-state="pressed"`. The secondary has no pressed look.
- `disabled`: the native button is `disabled`, at 0.5 opacity with a not-allowed cursor. A link has no disabled form.
- `loading`: the native button is disabled, has `aria-busy="true"` and reads `contactPage.formSending` ("SENDING…" / "ENVOI EN COURS…"), as the site's contact form does while it sends. A link has no loading form.

Colour changes take `motion.duration.color` with `motion.easing.standard`; with Reduce Motion they are instant.

## Accessibility

Role `button` for the `<button>` form; the `<a>` form is a link and is announced as one. The accessible name is the visible label. Both forms take keyboard focus in document order and show the focus ring on `:focus-visible`. The primary is 40px tall; the secondary is at least 24px in each direction (`a11y.min-target`, `size.target.web`). The label pairs pass AA in both appearances (tokens/contrast.json). A disabled button leaves the tab order; a loading one says it is busy.

On iOS the targets are 44pt (`size.target.ios`); VoiceOver gets the label in capitals, as drawn: `textCase` reaches the accessibility label too (the accessibility audit reads `BOOK A SCOPING CALL` for the catalog's "Book a Scoping Call"); it reads a disabled or loading button as dimmed, and a loading one by its label, `contactPage.formSending` ("SENDING…"), as iOS has no busy trait. The forced `focus` states show our ring outside the button, `focus.ring.offset` clear of it, as on the web; what Full Keyboard Access draws is not tested, because the simulator moves no focus for a test's Tab key.

On Android, the label shows in upper case and TalkBack reads the catalog text. The primary is drawn at `size.control.height` (40dp) in the middle of a box of `size.target.android`, and its touch bounds are 48dp; the focus ring stands around the drawn button, not the box; the secondary is at least `size.target.android` in each direction. Loading reads `button_sending` ("SENDING…" / "ENVOI EN COURS…"); Android has no busy state to announce. ATF estimates the contrast of the disabled and loading labels from pixels and warns (`TextContrastCheck` `WARNING`): Compose marks the button not enabled and its label enabled, so ATF's own rule for a disabled view does not reach the label. izzy-ds applies that rule: text contrast is not judged on an inactive control (WCAG 1.4.3 exempts it), so those warnings fail nothing.

## Internationalisation

Every label comes from `src/i18n/{locale}.json`. The button grows with its label (no fixed width, no truncation); the pseudo-locale's 40% longer text stays on the button. Nothing mirrors in right-to-left: the button has no icon, and its padding is inline-start and inline-end.

On iOS every label comes from the String Catalog (`Localizable.xcstrings`); the label wraps onto more lines at a large text size or in a long translation, and the secondary's underline spans the label's whole box, as on the web.

## Platform mapping

Web: a native `<button>` for actions and a native `<a>` for navigation, styled by the component's scoped CSS.

iOS: `DSButton`, a SwiftUI `Button` with its own `ButtonStyle` (`DSButtonStyle`), for actions. A control that only opens a page is a SwiftUI `Link` with the same style, its text upper-cased by the caller, or already in capitals in the catalog (the Card's), so VoiceOver announces a link, as with the web's `<a>` form: the services screen's call to action and the Card's link. The navigation bar's contact link is a `Link` too, but the system draws it, with no style of ours (Navigation spec). The primary is at least `size.target.ios` (44pt) tall, the secondary at least 44pt in each direction. Hover is the pointer's on iPad. The pressed 0.97 scale applies to the fill only: a scaled label is drawn outside its frame, which Apple's accessibility audit reports as clipped text. The colour change and the press take `motion.duration.color` with an ease-out curve (iOS has no easing token), and none with Reduce Motion. The label reads `typography.label`, which on iOS is the system font at the footnote text style, so it follows Dynamic Type. The secondary's underline sits `space.inline.xs` (4pt) under the text, as the site's `.btn-secondary` (`padding: 0 0 4px`, its 1px line at the bottom), and its label is sized to its full height, so a long one wraps rather than clips. The label is upper-cased on `DSButton`'s own text, not in the style: the case would reach the whole accessibility element, and the Card's link, drawn by the same style, has the service's title as its value.

Android: the primary is a Material `Button`, the secondary a `TextButton` with its underline drawn 4dp under the text. The ripple is off (`LocalRippleConfiguration provides null`), so the looks above are what shows. The site's numbers stay literal, as they have no token: 0.88 on hover, 0.5 when disabled or loading, and the 0.97 press scale (primary only), which moves over `motion.duration.color` with `motion.easing.standard`. Material's elevation is off, so a hovered primary casts no shadow. There is no transparent border: Android has no forced-colours mode. The label is `typography.label` at its token weight (700).

## Do's and don'ts

- Do use one primary per view; the 404 page pairs one primary with one secondary.
- Do keep labels in upper case through CSS (`text-transform`), never by changing the catalog text.
- Don't make a link look like the primary unless it is the page's main action.
- Don't disable a link or show it loading: use a native button for an action that can be unavailable or pending.
- Don't set a fixed width: French labels such as "RÉSERVER UN APPEL DE CADRAGE" are longer than the English.
