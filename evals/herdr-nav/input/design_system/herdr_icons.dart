import 'package:material_ui/material_ui.dart';

import 'herdr_theme.dart';

/// Monochrome agent family glyph rendered by [HerdrAgentIcon] (`NAV.md` §3).
enum HerdrAgentGlyph { claude, codex, agy, generic }

/// Crisp `14×14dp` clean-room monochrome vector glyph for detected Agents
/// (`NAV.md` §3). Zero dependency on external SVG loaders.
class HerdrAgentIcon extends StatelessWidget {
  const HerdrAgentIcon({
    super.key,
    required this.glyph,
    this.size = 14,
    this.selected = false,
    this.color,
    this.semanticLabel,
  });

  final HerdrAgentGlyph glyph;
  final double size;
  final bool selected;
  final Color? color;
  final String? semanticLabel;

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    final resolvedColor = color ?? (selected ? tokens.fg : tokens.muted);
    final label =
        semanticLabel ??
        switch (glyph) {
          HerdrAgentGlyph.claude => 'claude',
          HerdrAgentGlyph.codex => 'codex',
          HerdrAgentGlyph.agy => 'agy',
          HerdrAgentGlyph.generic => 'agent',
        };

    return Semantics(
      image: true,
      label: label,
      child: SizedBox(
        width: size,
        height: size,
        child: CustomPaint(
          painter: _AgentGlyphPainter(glyph: glyph, color: resolvedColor),
        ),
      ),
    );
  }
}

class _AgentGlyphPainter extends CustomPainter {
  const _AgentGlyphPainter({required this.glyph, required this.color});

  static const double _sixtyDegreesRadians = 1.0471975511965976;

  final HerdrAgentGlyph glyph;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final scaleX = size.width / 16.0;
    final scaleY = size.height / 16.0;
    canvas.save();
    canvas.scale(scaleX, scaleY);

    switch (glyph) {
      case HerdrAgentGlyph.claude:
        _paintClaude(canvas);
      case HerdrAgentGlyph.codex:
        _paintCodex(canvas);
      case HerdrAgentGlyph.agy:
        _paintAgy(canvas);
      case HerdrAgentGlyph.generic:
        _paintGeneric(canvas);
    }

    canvas.restore();
  }

  void _paintClaude(Canvas canvas) {
    final paint = Paint()
      ..color = color
      ..strokeWidth = 1.4
      ..strokeCap = StrokeCap.round
      ..style = PaintingStyle.stroke;

    const rays = <(Offset, Offset)>[
      (Offset(8.0, 1.4), Offset(8.0, 5.2)),
      (Offset(8.0, 10.8), Offset(8.0, 14.6)),
      (Offset(1.4, 8.0), Offset(5.2, 8.0)),
      (Offset(10.8, 8.0), Offset(14.6, 8.0)),
      (Offset(3.3, 3.3), Offset(6.0, 6.0)),
      (Offset(10.0, 10.0), Offset(12.7, 12.7)),
      (Offset(12.7, 3.3), Offset(10.0, 6.0)),
      (Offset(6.0, 10.0), Offset(3.3, 12.7)),
    ];
    for (final (a, b) in rays) {
      canvas.drawLine(a, b, paint);
    }
  }

  void _paintCodex(Canvas canvas) {
    final paint = Paint()
      ..color = color
      ..strokeWidth = 1.25
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round
      ..style = PaintingStyle.stroke;

    final petal = Path()
      ..moveTo(6.4, 5.2)
      ..lineTo(6.4, 3.4)
      ..arcToPoint(
        const Offset(10.1, 2.8),
        radius: const Radius.elliptical(1.9, 1.9),
        clockwise: true,
        largeArc: false,
      )
      ..lineTo(11.5, 3.6)
      ..lineTo(9.3, 6.8);

    for (var i = 0; i < 6; i++) {
      canvas.save();
      canvas.translate(8.0, 8.0);
      canvas.rotate(i * _sixtyDegreesRadians);
      canvas.translate(-8.0, -8.0);
      canvas.drawPath(petal, paint);
      canvas.restore();
    }
  }

  void _paintAgy(Canvas canvas) {
    final paint = Paint()
      ..color = color
      ..strokeWidth = 1.45
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round
      ..style = PaintingStyle.stroke;

    final arch = Path()
      ..moveTo(2.8, 13.4)
      ..lineTo(7.2, 2.8)
      ..quadraticBezierTo(8.0, 1.5, 8.8, 2.8)
      ..lineTo(13.2, 13.4);
    final crossbar = Path()
      ..moveTo(4.6, 10.2)
      ..quadraticBezierTo(8.0, 7.9, 11.4, 10.2);

    canvas.drawPath(arch, paint);
    canvas.drawPath(crossbar, paint);
  }

  void _paintGeneric(Canvas canvas) {
    final stroke = Paint()
      ..color = color
      ..strokeWidth = 1.35
      ..strokeCap = StrokeCap.square
      ..strokeJoin = StrokeJoin.miter
      ..style = PaintingStyle.stroke;

    final frame = Path()
      ..moveTo(8.0, 2.0)
      ..lineTo(14.0, 8.0)
      ..lineTo(8.0, 14.0)
      ..lineTo(2.0, 8.0)
      ..close();
    canvas.drawPath(frame, stroke);

    final fill = Paint()
      ..color = color
      ..style = PaintingStyle.fill;
    canvas.drawRect(const Rect.fromLTWH(6.75, 6.75, 2.5, 2.5), fill);
  }

  @override
  bool shouldRepaint(_AgentGlyphPainter oldDelegate) =>
      oldDelegate.glyph != glyph || oldDelegate.color != color;
}
