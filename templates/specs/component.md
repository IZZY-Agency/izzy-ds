---
spec: izzy-ds/component@1            # exact format identifier
name: __NAME__                       # PascalCase; the file is specs/components/<kebab-case-name>.md
status: draft                        # draft | stable | deprecated
platforms: [web, ios, android]       # non-empty subset of web, ios, android
built-from: []                       # names of component specs this one is built from
tokens:                              # allowlist per platform; every listed platform needs an entry
  web: []
  ios: []
  android: []
states: [default]                    # every state the component can be in; each must appear under "Variants and states"
a11y:
  role: __ROLE__                     # the accessibility role
  min-target: { web: 24px, ios: 44pt, android: 48dp }   # example value — set per component; minimum target size per platform (px, pt, dp)
i18n:
  expansion: 40%                     # example value — set per component; layout must survive this much text expansion
  rtl: mirror-icon-only              # example value — set per component; what flips in right-to-left
implementations:                     # repo-relative path per listed platform
  web: __WEB_IMPLEMENTATION__
  ios: __IOS_IMPLEMENTATION__
  android: __ANDROID_IMPLEMENTATION__
fixtures: []                         # subset of pseudo-long, pseudo-rtl, real-locales, largest-text, dark, edge-inputs
---

## Purpose

<!-- What it's for and when not to use it. -->

## Anatomy

<!-- Its parts and the components it's built from. -->

## Variants and states

<!-- Every state listed in frontmatter, with its tokens. -->

## Accessibility

<!-- Role, accessible name, focus order, what assistive tech announces, target size, contrast in every appearance, Reduce Motion behaviour. -->

## Internationalisation

<!-- String sources, expansion behaviour, truncation rule, what mirrors in RTL and what doesn't, plurals, locale formatting of numbers/dates inside it. -->

## Platform mapping

<!-- The native control it maps to on each platform (native controls first, per HIG and Material 3) and any platform-specific behaviour. -->

## Do's and don'ts

<!-- Concrete, with values. -->
