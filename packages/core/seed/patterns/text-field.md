---
component: TextField
provenance:
  source: seed
---

# Text Field

## Purpose

A single line of text typed by the person.

## Use when

A short free value is asked: a title, a name, an email, a password.

## Do not use when

The value is one of a few choices (use Chip), or is long text.

## Anatomy

A label above, the input, an optional helper, and an error slot.

## Variants

The `type` prop selects the keyboard: text, email, password, number.

## States

default, focused, disabled; an error is a Status in its `error` slot.

## Behavior

Validation runs on submit, or when the field is left; the error says what to fix.

## Accessibility

The label is always visible and tied to the input; an error is announced with its icon and text, never by color alone.

## Layer

Base.

## Adaptation

Fills the width of its container.
