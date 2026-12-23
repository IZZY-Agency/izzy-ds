---
spec: izzy-ds/pattern@1
name: EmptyState
status: stable
platforms: [web, ios, android]
built-from: [Button]
tokens:
  web: [color.text.body, color.text.muted, letter-spacing.eyebrow, space.inline.md, space.page.gutter, space.stack.md, space.stack.xl, typography.eyebrow]
  ios: [color.text.body, color.text.muted, letter-spacing.eyebrow, space.page.gutter, space.stack.md, space.stack.xl, typography.body, typography.eyebrow]
  android: [color.text.body, color.text.muted, letter-spacing.eyebrow, space.page.gutter, space.stack.md, space.stack.xl, typography.body, typography.eyebrow]
states: [default]
a11y:
  min-target: { web: 24px, ios: 44pt, android: 48dp }
i18n:
  expansion: 40%
  rtl: none
implementations:
  web: web/src/components/EmptyState.astro
  ios: ios/IzzyExample/Components/DSEmptyState.swift
  android: android/app/src/main/kotlin/agency/izzy/ds/example/ui/components/DsEmptyState.kt
fixtures: [pseudo-long, pseudo-rtl, real-locales, largest-text, dark]
---

## Purpose

What a page says when there is nothing to show, and where to go next. It is built from izzy.agency's 404 page (`.error-title`, `.error-sub` and `.error-btns`, src/pages/404.astro and src/styles/pages.css at b078e5c).

## Anatomy

A centred column, `space.stack.md` between its parts, `space.stack.xl` above and below and `space.page.gutter` on each inline side:

- the label, a heading (`h2`, or `h1` when the empty state is the page), in `color.text.muted`, `typography.eyebrow` in upper case with `letter-spacing.eyebrow`;
- the description in `color.text.body`, at most 60 characters wide;
- the actions: a primary Button and, when given, a secondary Button, stacked `space.inline.md` apart.

## Variants and states

- `default`: as in Anatomy; with or without the secondary action.

## Accessibility

The label is a heading, so the message is found by heading navigation. The actions are Buttons, with their own focus, names and target sizes (specs/components/button.md); the secondary is at least 24px in each direction (`a11y.min-target`). Every text pair passes AA in both appearances (tokens/contrast.json).

## Internationalisation

The texts come from `src/i18n/{locale}.json` (`error.404.label`, `error.404.desc`, `error.404.goHome`, `error.404.contactUs`). The column wraps; nothing truncates. The text is centred, so it reads the same in right-to-left; nothing flips.

## Platform mapping

Web: a `<section>` with a heading, a paragraph and the Buttons' native links.

iOS: `DSEmptyState`, a `VStack` of the label (a header for VoiceOver; it has no `h1`/`h2` level), the description and one primary `DSButton`; it takes no secondary action. Its action moves inside the app, so it is a Button, not a `Link`; a next step that only opens a web page would be a `Link` with `DSButtonStyle` (Button spec). It always sits in a `ScrollView`, centred while it is shorter than the screen, so a large text size or a long translation scrolls. The description takes the column's width: in portrait an iPhone is narrower than the 60-character measure, in landscape the line runs longer than it, because SwiftUI has no character-width unit and the tokens hold no measure.

Android: a `Column` of the label, a heading that shows in upper case and that TalkBack reads as the catalog has it, the description and one primary DsButton; there is no secondary, as on iOS. The description has no 60-character measure, and the caller scrolls the column.

## Do's and don'ts

- Do say what happened and offer the next step: the 404 offers home and contact.
- Do keep one primary action.
- Don't show an empty state where content is still loading.
