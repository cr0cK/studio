---
component: Button
provenance:
  source: seed
---

# Button

## Purpose

The action a person takes on a page or in an overlay.

## Use when

An action changes something, saves, sends, or moves to another place.

## Do not use when

The target is a destination in a list or a menu (use a ListItem), or a value is chosen (use a Chip or a Switch).

## Anatomy

A label, and an optional leading icon.

## Variants

`primary` is the one action the page exists for; `secondary` the others; `ghost` a quiet action beside a primary; `destructive` an action that deletes or cannot be undone.

## States

default, pressed, disabled.

## Behavior

One `primary` per page and per overlay. A `destructive` action asks for confirmation in a Dialog unless it is inside one.

## Accessibility

Text label always; a touch target of at least the product minimum; a visible focus ring.

## Layer

Base, or the layer of the overlay that holds it.

## Adaptation

Full width in a Sheet at compact; inline at medium and expanded.
