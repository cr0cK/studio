---
component: ListItem
provenance:
  source: seed
---

# List Item

## Purpose

One row of a list.

## Use when

Records or choices are listed and one can be opened.

## Do not use when

The content is a card with several blocks (use Card).

## Anatomy

An optional icon, a title, an optional subtitle, and one trailing control.

## Variants

None.

## States

default, pressed, disabled.

## Behavior

The whole row is the target of its action; the trailing control has its own.

## Accessibility

A single long title is truncated with the full text as its title attribute.

## Layer

Base; inside a Menu it is a menu entry.

## Adaptation

Rows keep their height; the trailing control may move to the next line at compact.
