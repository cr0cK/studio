---
component: Banner
provenance:
  source: seed
---

# Banner

## Purpose

A message that stays in the flow of the page.

## Use when

The page or a section has a state to report with actions: offline, expired, an incident.

## Do not use when

The message is transient (use a Toast), or about one field (use a Status).

## Anatomy

An icon, a label, and the actions.

## Variants

`info`, `success`, `warning`, `danger`.

## States

default.

## Behavior

It stays until the condition ends or it is dismissed by its action.

## Accessibility

role=status; the label and the icon carry the message.

## Layer

Base.

## Adaptation

Its actions wrap under the label when the row is too narrow, at compact first.
