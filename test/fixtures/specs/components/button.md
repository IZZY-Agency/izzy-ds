---
# test input: design §6.2 example
spec: izzy-ds/component@1
name: Button
status: stable
platforms: [web, ios, android]
built-from: [Icon, Spinner]
tokens:
  web: [color.action.primary, color.text.on-action, radius.control, space.inline.md]
  ios: [color.action.primary, color.text.on-action, radius.control, space.inline.md]
  android: [color.action.primary, color.text.on-action, radius.control, space.inline.md]
states: [default, hover, focus, pressed, disabled, loading]
a11y:
  role: button
  min-target: { web: 24px, ios: 44pt, android: 48dp }
i18n:
  expansion: 40%
  rtl: mirror-icon-only
implementations:
  web: src/components/Button.tsx
  ios: Sources/DesignSystem/Button.swift
  android: designsystem/src/main/kotlin/designsystem/Button.kt
fixtures: [pseudo-long, pseudo-rtl, real-locales, largest-text, dark, edge-inputs]
---

# Button

## Purpose

Triggers an action; not for navigation.

## Anatomy

A label with an optional Icon and a Spinner while loading.

## Variants and states

The default, hover, focus, pressed, disabled and loading states.

## Accessibility

Role button, with a target of at least the platform minimum.

## Internationalisation

The label grows by 40% and only the icon mirrors in right-to-left.

## Platform mapping

Maps to the native button on each platform.

## Do's and don'ts

Do keep one primary button per view; don't nest buttons.
