---
spec: izzy-ds/component@1
name: Button
status: stable
platforms: [web, android]
built-from: []
tokens:
  web: [border.width.default, color.action.primary, color.focus.ring, color.text.link, color.text.muted, color.text.on-action, focus.ring.offset, focus.ring.width, letter-spacing.label, motion.duration.color, motion.easing.standard, radius.control, size.control.height, size.target.web, space.inline.md, space.inline.sm, space.inline.xs, typography.label]
  android: [border.width.default, color.action.primary, color.focus.ring, color.text.link, color.text.muted, color.text.on-action, focus.ring.offset, focus.ring.width, letter-spacing.label, motion.duration.color, motion.easing.standard, radius.control, size.control.height, size.target.android, space.inline.md, space.inline.xs, typography.label]
states: [default, hover, hover-secondary, focus, focus-secondary, pressed, disabled, loading]
a11y:
  role: button
  min-target: { web: 24px, android: 48dp }
i18n:
  expansion: 40%
  rtl: none
implementations:
  web: web/src/components/Button.astro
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

On Android, the label shows in upper case and TalkBack reads the catalog text. The primary is drawn at `size.control.height` (40dp) and reaches 48dp through Material's touch bounds; the secondary is at least `size.target.android` in each direction. Loading reads `button_sending` ("SENDING…" / "ENVOI EN COURS…"); Android has no busy state to announce. ATF estimates the contrast of the disabled and loading labels from pixels and warns (`TextContrastCheck` `WARNING`): Compose marks the button not enabled and its label enabled, so ATF's own rule for a disabled view does not reach the label. izzy-ds applies that rule: text contrast is not judged on an inactive control (WCAG 1.4.3 exempts it), so those warnings fail nothing.

## Internationalisation

Every label comes from `src/i18n/{locale}.json`. The button grows with its label (no fixed width, no truncation); the pseudo-locale's 40% longer text stays on the button. Nothing mirrors in right-to-left: the button has no icon, and its padding is inline-start and inline-end.

## Platform mapping

Web: a native `<button>` for actions and a native `<a>` for navigation, styled by the component's scoped CSS.

Android: the primary is a Material `Button`, the secondary a `TextButton` with its underline drawn 4dp under the text. The ripple is off (`LocalRippleConfiguration provides null`), so the looks above are what shows. The site's numbers stay literal, as they have no token: 0.88 on hover, 0.5 when disabled or loading, and the 0.97 press scale (primary only). There is no transparent border: Android has no forced-colours mode. The label is `typography.label` at its token weight (700).

## Do's and don'ts

- Do use one primary per view; the 404 page pairs one primary with one secondary.
- Do keep labels in upper case through CSS (`text-transform`), never by changing the catalog text.
- Don't make a link look like the primary unless it is the page's main action.
- Don't disable a link or show it loading: use a native button for an action that can be unavailable or pending.
- Don't set a fixed width: French labels such as "RÉSERVER UN APPEL DE CADRAGE" are longer than the English.
