---
component: Card
provenance:
  source: seed
---

# Card

## Purpose

A surface that groups related content.

## Use when

Several blocks belong together: a summary, a record with its actions.

## Do not use when

The content is one line (use ListItem).

## Anatomy

An optional title, and the content slot.

## Variants

`flat` sits on the page; `raised` stands out with an elevation.

## States

default, pressed.

## Behavior

Pressing the card follows its action, if it has one.

## Accessibility

A card with an action is one target, not many.

## Layer

Base.

## Adaptation

A Grid places cards in columns of at least `size.column.md`.
