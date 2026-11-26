---
# test input
spec: izzy-ds/component@1
name: Button
status: stable
platforms: [web]
tokens:
  web: []
states: [default, muted, disabled]
a11y:
  role: button
i18n:
  expansion: 40%
  rtl: none
implementations:
  web: src/components/Button.tsx
---

# Button

## Purpose

Test input: triggers an action.

## Anatomy

Test input: a label.

## Variants and states

Test input: the default, muted and disabled states (stories in src/components/Button.stories.tsx).

## Accessibility

Test input: role button.

## Internationalisation

Test input: the label comes from the translation catalog.

## Platform mapping

Test input: a native button on the web.

## Do's and don'ts

Test input: do keep the label short.
