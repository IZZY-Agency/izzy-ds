---
# test input: design §6.2 example
spec: izzy-ds/pattern@1
name: FormRow
status: draft
platforms: [web]
built-from: [TextField]
tokens:
  web: [space.stack.md]
states: [default, error]
a11y:
  min-target: { web: 24px }
i18n:
  expansion: 40%
  rtl: mirror-all
implementations:
  web: src/patterns/FormRow.tsx
fixtures: [pseudo-long, pseudo-rtl]
---

## Purpose

Lays out a label, a TextField and a message.

## Anatomy

A label above a TextField, with a message below.

## Variants and states

The default and error states.

## Accessibility

The label is associated with the field.

## Internationalisation

The label wraps; the row mirrors in right-to-left.

## Platform mapping

A form row on the web.

## Do's and don'ts

Do show the message under the field; don't hide the label.
