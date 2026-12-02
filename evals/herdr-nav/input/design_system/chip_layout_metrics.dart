import 'dart:ui' show clampDouble;

import 'package:material_ui/material_ui.dart';

import 'herdr_theme.dart';

/// Measures intrinsic key-only and key+value pixel widths for `HerdrChip`
/// without requiring lower-level `flutter/rendering.dart` mixins.
TextStyle chipLabelTextStyle(HerdrThemeTokens tokens, Color foreground) {
  return tokens.monoBody.copyWith(
    color: foreground,
    fontSize: 9.5,
    height: 18 / 9.5,
    fontWeight: FontWeight.w700,
    letterSpacing: 0.38,
  );
}

TextStyle chipValueTextStyle(HerdrThemeTokens tokens) {
  return tokens.monoBody.copyWith(
    color: tokens.fg,
    fontSize: 11,
    height: 18 / 11,
    fontWeight: FontWeight.w500,
  );
}

TextStyle herdrButtonTextStyle(
  HerdrThemeTokens tokens, {
  required bool compact,
}) {
  return tokens.monoBody.copyWith(
    fontSize: compact ? 11 : 12.5,
    height: 1.15,
    fontWeight: FontWeight.w600,
  );
}

EdgeInsets herdrButtonPadding({required bool compact}) {
  return compact
      ? const EdgeInsets.symmetric(
          horizontal: HerdrSpacing.space12,
          vertical: HerdrSpacing.space6,
        )
      : const EdgeInsets.symmetric(
          horizontal: HerdrSpacing.space14,
          vertical: HerdrSpacing.space8,
        );
}

double measureTextWidth(
  BuildContext context,
  String text,
  TextStyle style, {
  TextDirection textDirection = TextDirection.ltr,
}) {
  final painter = TextPainter(
    text: TextSpan(text: text, style: style),
    maxLines: 1,
    textDirection: textDirection,
    textScaler: MediaQuery.textScalerOf(context),
  )..layout();
  final width = painter.width.ceilToDouble();
  painter.dispose();
  return width;
}

/// Water-fills [budget] across chips so every key fits before long values
/// truncate. Returns allocated outer chip widths (including 10dp padding).
List<double> distributeChipWidths({
  required List<double> keyMinWidths,
  required List<double> desiredWidths,
  required double budget,
  required double gap,
}) {
  final count = desiredWidths.length;
  if (count == 0) return const <double>[];
  final usable = clampDouble(budget - gap * count, 0, budget);
  final alloc = List<double>.filled(count, 0);
  final clampedKeys = [
    for (var i = 0; i < count; i++)
      clampDouble(keyMinWidths[i], 0, desiredWidths[i]),
  ];
  final minSum = clampedKeys.fold<double>(0, (a, b) => a + b);
  if (minSum >= usable) {
    if (minSum > 0) {
      final scale = usable / minSum;
      for (var i = 0; i < count; i++) {
        alloc[i] = clampedKeys[i] * scale;
      }
    }
    return alloc;
  }

  var remaining = usable;
  for (var i = 0; i < count; i++) {
    alloc[i] = clampedKeys[i];
    remaining -= clampedKeys[i];
  }

  while (remaining > 0.5) {
    final needy = <int>[
      for (var i = 0; i < count; i++)
        if (desiredWidths[i] - alloc[i] > 0.5) i,
    ];
    if (needy.isEmpty) break;
    final share = remaining / needy.length;
    var used = 0.0;
    for (final idx in needy) {
      final need = desiredWidths[idx] - alloc[idx];
      final add = need < share ? need : share;
      alloc[idx] += add;
      used += add;
    }
    if (used <= 0.01) break;
    remaining -= used;
  }
  return alloc;
}
