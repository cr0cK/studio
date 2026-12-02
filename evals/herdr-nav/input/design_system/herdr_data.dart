import 'package:material_ui/material_ui.dart';

import 'herdr_theme.dart';

/// Bordered `bg`-tinted box rendering selectable monospace text for
/// fingerprints, host targets, and Tailscale check URLs.
class HerdrMonoBox extends StatelessWidget {
  const HerdrMonoBox({
    super.key,
    required this.text,
    this.padding = const EdgeInsets.symmetric(
      horizontal: HerdrSpacing.space12,
      vertical: HerdrSpacing.space10,
    ),
    this.style,
    this.danger = false,
  });

  final String text;
  final EdgeInsetsGeometry padding;
  final TextStyle? style;
  final bool danger;

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    return Container(
      width: double.infinity,
      decoration: BoxDecoration(
        color: tokens.bg,
        border: Border.all(color: danger ? tokens.danger : tokens.borderStrong),
        borderRadius: BorderRadius.circular(tokens.radiusControl),
      ),
      padding: padding,
      child: SelectableText(text, style: style ?? tokens.monoBox),
    );
  }
}

/// Entry displayed in a [HerdrKeyValueList].
@immutable
class HerdrKeyValueRow {
  const HerdrKeyValueRow({
    required this.label,
    required this.value,
    this.monospaceValue = false,
    this.valueWidget,
  });

  final String label;
  final String value;
  final bool monospaceValue;
  final Widget? valueWidget;
}

/// Aligned label/value list for diagnostics, probe summaries, and `WS-DETAIL`.
///
/// Uses `tokens.surfaceElevated` on the key column and `tokens.surface` on the
/// value column separated by a `1px` `tokens.border` divider per `NAV.md` §4.1.
class HerdrKeyValueList extends StatelessWidget {
  const HerdrKeyValueList({
    super.key,
    required this.rows,
    this.labelWidth = 112,
    this.rowSpacing = HerdrSpacing.space6,
    this.showRowDividers = true,
  });

  final List<HerdrKeyValueRow> rows;
  final double labelWidth;
  final double rowSpacing;
  final bool showRowDividers;

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;

    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (var i = 0; i < rows.length; i++)
          DecoratedBox(
            decoration: BoxDecoration(
              color: tokens.surface,
              border: showRowDividers
                  ? Border(bottom: BorderSide(color: tokens.border))
                  : null,
            ),
            child: IntrinsicHeight(
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Container(
                    width: labelWidth,
                    color: tokens.surfaceElevated,
                    padding: const EdgeInsets.symmetric(
                      horizontal: HerdrSpacing.space12,
                      vertical: HerdrSpacing.space8,
                    ),
                    alignment: Alignment.centerLeft,
                    child: Text(
                      rows[i].label,
                      style: tokens.monoBody.copyWith(
                        color: tokens.muted,
                        fontSize: 11,
                        height: 1.35,
                      ),
                    ),
                  ),
                  Container(width: 1, color: tokens.border),
                  Expanded(
                    child: Container(
                      color: tokens.surface,
                      padding: const EdgeInsets.symmetric(
                        horizontal: HerdrSpacing.space12,
                        vertical: HerdrSpacing.space8,
                      ),
                      alignment: Alignment.centerLeft,
                      child:
                          rows[i].valueWidget ??
                          Text(
                            rows[i].value,
                            style: rows[i].monospaceValue
                                ? tokens.monoBody.copyWith(
                                    color: tokens.fg,
                                    fontSize: 11.5,
                                    height: 1.3,
                                    fontWeight: FontWeight.w500,
                                  )
                                : TextStyle(
                                    fontFamily: HerdrTypography.uiFamily,
                                    color: tokens.fg,
                                    fontSize: 12,
                                    height: 1.3,
                                    fontWeight: FontWeight.w500,
                                  ),
                          ),
                    ),
                  ),
                ],
              ),
            ),
          ),
      ],
    );
  }
}
