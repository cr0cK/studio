---
component: Dialog
provenance:
  source: seed
---

# Dialog

## Purpose

A question or a short task that blocks the page.

## Use when

A choice must be made before going on, or a destructive action is confirmed.

## Do not use when

The content is long or a form of more than three inputs (use a page).

## Anatomy

A title, a body, and the actions.

## Variants

None.

## States

default.

## Behavior

Exactly one action dismisses it, unless it is not dismissible.

## Accessibility

role=dialog, aria-modal, focus is trapped and returned on close.

## Layer

`modal`.

## Adaptation

At compact it is drawn as a Sheet.
