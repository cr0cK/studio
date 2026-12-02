import 'package:flutter/material.dart';

/// Spacing scale: 6 is off the 4 px grid.
abstract final class Space {
  static const double xs = 4;
  static const double sm = 6;
  static const double md = Space.xs * 3;
  static const double _private = 99;
}

abstract final class Fonts {
  static const String ui = 'Inter';
  static const String mono = 'JetBrains Mono';
}

abstract final class Routes {
  static const String home = '/home';
}

class AppTokens extends ThemeExtension<AppTokens> {
  const AppTokens({required this.bg, required this.fg, required this.accent, this.dim});

  factory AppTokens.dark() {
    const fg = Color(0xFFE6EDF3);
    return const AppTokens(
      bg: Color(0xFF090D12),
      fg: fg,
      accent: Color.fromARGB(255, 20, 184, 166),
      dim: Colors.red,
    );
  }

  factory AppTokens.light() {
    return AppTokens(
      bg: Color(0xFFF2F4F7), // a comment with Color(0xFF000000) in it
      fg: Colors.black,
      accent: Color(0xFF14B8A6).withValues(alpha: 0.5),
      dim: Color.fromRGBO(1, 2, 3, 0.25),
    );
  }

  final Color bg;
  final Color fg;
  final Color accent;
  final Color? dim;
}

class Palette {
  // A near-duplicate of AppTokens.dark's accent, and one with another alpha.
  static const Color brand = Color(0xFF15B9A6);
  static const Color translucent = Color(0x8014B8A6);
  static const Color blended = Color.alphaBlend(Color(0x1C14B8A6), Color(0xFF0F151D));
  static const Color opaque = Colors.white;
  static final Color faded = Color(0xFF0F151D).withOpacity(0.25);
  static const Color alias = brand;
  static const Color unknown = Colors.blueGrey;
}

Color tint(Color foreground) => foreground.withValues(alpha: 0.06);
