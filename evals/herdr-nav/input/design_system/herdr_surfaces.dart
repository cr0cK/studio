import 'dart:ui' show clampDouble;

import 'package:material_ui/material_ui.dart';

import 'chip_layout_metrics.dart';
import 'herdr_feedback.dart';
import 'herdr_icons.dart';
import 'herdr_theme.dart';

/// Surface variant for [HerdrCard].
enum HerdrCardVariant { standard, muted }

/// Bordered `0px` CLI card container (`surface` or `surfaceElevated`) with
/// optional `>= 48x48dp` interactive tap support.
class HerdrCard extends StatelessWidget {
  const HerdrCard({
    super.key,
    required this.child,
    this.variant = HerdrCardVariant.standard,
    this.padding = const EdgeInsets.all(HerdrSpacing.space14),
    this.onTap,
  });

  final Widget child;
  final HerdrCardVariant variant;
  final EdgeInsetsGeometry padding;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    final bgColor = variant == HerdrCardVariant.muted
        ? tokens.surfaceElevated
        : tokens.surface;
    final radius = BorderRadius.circular(tokens.radiusCard);

    final content = Padding(padding: padding, child: child);

    return Material(
      color: bgColor,
      shape: RoundedRectangleBorder(
        borderRadius: radius,
        side: BorderSide(color: tokens.border),
      ),
      clipBehavior: Clip.antiAlias,
      child: onTap == null
          ? content
          : InkWell(
              onTap: onTap,
              borderRadius: radius,
              child: ConstrainedBox(
                constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
                child: content,
              ),
            ),
    );
  }
}

/// Expandable `0px` CLI section (`40dp` Portrait/Tablet, `32dp` Landscape)
/// with optional secondary hint and recessed `tokens.bg` body.
class HerdrCollapsibleSection extends StatefulWidget {
  const HerdrCollapsibleSection({
    super.key,
    required this.title,
    this.subtitle,
    required this.child,
    this.initiallyExpanded = false,
    this.compact,
    this.onExpansionChanged,
  });

  final String title;
  final String? subtitle;
  final Widget child;
  final bool initiallyExpanded;
  final bool? compact;
  final ValueChanged<bool>? onExpansionChanged;

  @override
  State<HerdrCollapsibleSection> createState() =>
      _HerdrCollapsibleSectionState();
}

class _HerdrCollapsibleSectionState extends State<HerdrCollapsibleSection> {
  late bool _expanded = widget.initiallyExpanded;

  void _toggle() {
    setState(() {
      _expanded = !_expanded;
    });
    widget.onExpansionChanged?.call(_expanded);
  }

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    final isCompact = widget.compact ?? isHerdrLandscape(context);
    final headerHeight = isCompact ? 32.0 : 40.0;
    final radius = BorderRadius.circular(tokens.radiusControl);

    return Material(
      color: tokens.surface,
      shape: RoundedRectangleBorder(
        borderRadius: radius,
        side: BorderSide(
          color: _expanded ? tokens.borderStrong : tokens.border,
        ),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          InkWell(
            onTap: _toggle,
            borderRadius: radius,
            child: ConstrainedBox(
              constraints: BoxConstraints(
                minWidth: 48,
                minHeight: headerHeight,
              ),
              child: Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: HerdrSpacing.space12,
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: Row(
                        children: [
                          Text(
                            widget.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: tokens.monoBody.copyWith(
                              color: tokens.fg,
                              fontSize: 11,
                              height: 1.0,
                              fontWeight: FontWeight.w700,
                              letterSpacing: 0.44,
                            ),
                          ),
                          if (widget.subtitle != null &&
                              widget.subtitle!.isNotEmpty) ...[
                            const SizedBox(width: HerdrSpacing.space8),
                            Expanded(
                              child: Text(
                                widget.subtitle!,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontFamily: HerdrTypography.uiFamily,
                                  color: tokens.muted,
                                  fontSize: 11,
                                  height: 1.0,
                                ),
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),
                    const SizedBox(width: HerdrSpacing.space8),
                    Text(
                      _expanded ? '▴' : '▾',
                      style: tokens.monoBody.copyWith(
                        color: _expanded ? tokens.accent : tokens.muted,
                        fontSize: 12,
                        height: 1.0,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
          Visibility(
            visible: _expanded,
            maintainState: true,
            child: DecoratedBox(
              decoration: BoxDecoration(
                color: tokens.bg,
                border: Border(top: BorderSide(color: tokens.border)),
              ),
              child: Padding(
                padding: const EdgeInsets.all(HerdrSpacing.space12),
                child: widget.child,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Hierarchical visual level for [HerdrSectionHeader] (`NAV.md` §4.1).
enum HerdrSectionHeaderVariant { sheetTitle, section }

/// Fixed-height uppercase CLI section header (`40dp` Portrait/Tablet, `32dp`
/// Landscape) per `NAV.md` §4.1 with optional flush close trigger.
class HerdrSectionHeader extends StatelessWidget {
  const HerdrSectionHeader({
    super.key,
    required this.title,
    this.trailing,
    this.onClose,
    this.closeSemanticLabel,
    this.tone = HerdrTone.neutral,
    this.variant = HerdrSectionHeaderVariant.section,
    this.compact = false,
  });

  final String title;
  final Widget? trailing;
  final VoidCallback? onClose;
  final String? closeSemanticLabel;
  final HerdrTone tone;
  final HerdrSectionHeaderVariant variant;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    final headerHeight = compact ? 32.0 : 40.0;
    final toneColor = switch (tone) {
      HerdrTone.danger => tokens.danger,
      HerdrTone.warn => tokens.warn,
      HerdrTone.ok => tokens.ok,
      HerdrTone.accent => tokens.accent,
      HerdrTone.neutral => tokens.fg,
    };

    final isSheetTitle = variant == HerdrSectionHeaderVariant.sheetTitle;
    final bgColor = isSheetTitle ? tokens.surfaceElevated : tokens.bg;
    final titleColor = isSheetTitle
        ? (tone == HerdrTone.danger ? tokens.danger : tokens.fg)
        : toneColor;
    final hasClose = onClose != null;

    return Container(
      height: headerHeight,
      padding: EdgeInsets.only(
        left: HerdrSpacing.space10,
        right: hasClose ? 0 : HerdrSpacing.space10,
      ),
      decoration: BoxDecoration(
        color: bgColor,
        border: Border(bottom: BorderSide(color: tokens.borderStrong)),
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(
              title.toUpperCase(),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: tokens.monoBody.copyWith(
                color: titleColor,
                fontSize: isSheetTitle ? 11.5 : 10.5,
                height: 1.1,
                fontWeight: FontWeight.w700,
                letterSpacing: isSheetTitle ? 0.42 : 0.63,
              ),
            ),
          ),
          if (trailing != null) ...[
            const SizedBox(width: HerdrSpacing.space6),
            trailing!,
          ],
          if (hasClose)
            Semantics(
              button: true,
              label: closeSemanticLabel ?? 'Close',
              onTap: onClose,
              child: ExcludeSemantics(
                child: Material(
                  color: Colors.transparent,
                  child: InkWell(
                    onTap: onClose,
                    child: SizedBox(
                      width: headerHeight,
                      height: headerHeight,
                      child: Center(
                        child: Text(
                          '×',
                          style: tokens.monoBody.copyWith(
                            color: tokens.muted,
                            fontSize: 16,
                            height: 1.0,
                            fontWeight: FontWeight.w500,
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _WorkspaceGroupItemScope extends InheritedWidget {
  const _WorkspaceGroupItemScope({required this.isLast, required super.child});

  final bool isLast;

  static bool isLastChild(BuildContext context) {
    return context
            .dependOnInheritedWidgetOfExactType<_WorkspaceGroupItemScope>()
            ?.isLast ??
        false;
  }

  @override
  bool updateShouldNotify(_WorkspaceGroupItemScope oldWidget) =>
      oldWidget.isLast != isLast;
}

/// Framed `1px borderStrong` workspace container card (`NAV.md` §4.1)
/// enclosing one [HerdrWorkspaceHeader] and its child entity rows/stages,
/// suppressing the bottom divider on its last child.
class HerdrWorkspaceGroup extends StatelessWidget {
  const HerdrWorkspaceGroup({
    super.key,
    required this.header,
    required this.children,
  });

  final Widget header;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    return DecoratedBox(
      decoration: BoxDecoration(
        color: tokens.surface,
        border: Border.all(color: tokens.borderStrong),
      ),
      child: Padding(
        padding: const EdgeInsets.all(1),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _WorkspaceGroupItemScope(isLast: children.isEmpty, child: header),
            for (var i = 0; i < children.length; i++)
              _WorkspaceGroupItemScope(
                isLast: i == children.length - 1,
                child: children[i],
              ),
          ],
        ),
      ),
    );
  }
}

/// Clean 2-slot workspace card header (`border-left: 0`, `36dp` Portrait/Tablet,
/// `32dp` Landscape) with optional right-aligned context string and `›` chevron
/// (`NAV.md` §4.1).
class HerdrWorkspaceHeader extends StatelessWidget {
  const HerdrWorkspaceHeader({
    super.key,
    required this.title,
    this.contextText,
    this.onTap,
    this.showChevron = true,
    this.compact = false,
    this.semanticLabel,
  });

  final String title;
  final String? contextText;
  final VoidCallback? onTap;
  final bool showChevron;
  final bool compact;
  final String? semanticLabel;

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    final headerHeight = compact ? 32.0 : 36.0;
    final showBottomBorder = !_WorkspaceGroupItemScope.isLastChild(context);

    final innerRow = Container(
      height: headerHeight,
      padding: EdgeInsets.symmetric(
        horizontal: compact ? HerdrSpacing.space8 : HerdrSpacing.space10,
      ),
      decoration: BoxDecoration(
        border: showBottomBorder
            ? Border(bottom: BorderSide(color: tokens.border))
            : null,
      ),
      child: Row(
        children: [
          Flexible(
            flex: 3,
            fit: FlexFit.loose,
            child: Text(
              title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: tokens.monoBody.copyWith(
                color: tokens.fg,
                fontSize: 11.5,
                height: 18 / 11.5,
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
          if (contextText != null && contextText!.isNotEmpty) ...[
            const SizedBox(width: HerdrSpacing.space8),
            Expanded(
              flex: 2,
              child: Text(
                contextText!,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.right,
                style: tokens.monoBody.copyWith(
                  color: tokens.muted,
                  fontSize: 10.5,
                  height: 18 / 10.5,
                ),
              ),
            ),
          ] else
            const Spacer(),
          if (showChevron) ...[
            const SizedBox(width: HerdrSpacing.space8),
            Text(
              '›',
              style: tokens.monoBody.copyWith(
                color: tokens.muted,
                fontSize: 13,
                height: 1.0,
                fontWeight: FontWeight.w700,
              ),
            ),
          ],
        ],
      ),
    );

    final semanticsWrapped = semanticLabel == null
        ? innerRow
        : Semantics(
            container: true,
            button: onTap != null,
            label: semanticLabel,
            onTap: onTap,
            child: ExcludeSemantics(child: innerRow),
          );

    return Material(
      color: tokens.surfaceElevated,
      child: onTap == null
          ? semanticsWrapped
          : InkWell(
              excludeFromSemantics: semanticLabel != null,
              onTap: onTap,
              child: semanticsWrapped,
            ),
    );
  }
}

/// Uniform-height CLI Agent/Shell row (`48dp` Portrait/Tablet, `44dp` Landscape)
/// with leading `6×6dp` status `.dot` (zero `3px` left rail), optional
/// monochrome [HerdrAgentIcon], flush `18dp` top track, `selBg@surface`
/// selection, and assistive [Semantics] status label per `NAV.md` §3 & §4.1.
class HerdrAgentRow extends StatelessWidget {
  const HerdrAgentRow({
    super.key,
    required this.tone,
    required this.name,
    this.leadingGlyph,
    this.chips = const <HerdrChip>[],
    this.subtitle,
    this.monospaceSubtitle = false,
    this.selected = false,
    this.trailing,
    this.showChevron = true,
    this.chevron = '▸',
    this.showBottomBorder,
    this.onTap,
    this.compact = false,
    this.semanticLabel,
  });

  final HerdrTone tone;
  final String name;
  final HerdrAgentGlyph? leadingGlyph;
  final List<HerdrChip> chips;
  final String? subtitle;
  final bool monospaceSubtitle;
  final bool selected;
  final Widget? trailing;
  final bool showChevron;
  final String chevron;
  final bool? showBottomBorder;
  final VoidCallback? onTap;
  final bool compact;
  final String? semanticLabel;

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    final dotColor = tokens.tonePalette(tone).foreground;
    final bgColor = selected ? tokens.selectedRowSurface : tokens.surface;
    final rowHeight = compact ? 44.0 : 48.0;
    final subtitleColor = selected ? tokens.fg : tokens.muted;
    final hasBottomBorder =
        showBottomBorder ?? !_WorkspaceGroupItemScope.isLastChild(context);

    final Widget? resolvedTrailing =
        trailing ??
        (showChevron
            ? SizedBox(
                width: 14,
                child: Text(
                  chevron,
                  textAlign: TextAlign.center,
                  style: tokens.monoBody.copyWith(
                    color: tone == HerdrTone.danger
                        ? tokens.accent
                        : tokens.muted,
                    fontSize: 13,
                    height: 1.0,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              )
            : null);

    final mainColumn = Column(
      mainAxisAlignment: MainAxisAlignment.center,
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        SizedBox(
          height: 18,
          child: _TitleAndChipsLine(
            leadingDot: Container(width: 6, height: 6, color: dotColor),
            leadingIcon: leadingGlyph == null
                ? null
                : HerdrAgentIcon(
                    glyph: leadingGlyph!,
                    size: 14,
                    selected: selected,
                  ),
            title: Text(
              name,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontFamily: HerdrTypography.uiFamily,
                color: tokens.fg,
                fontSize: 12.5,
                height: 18 / 12.5,
                fontWeight: FontWeight.w600,
              ),
            ),
            trailingChips: chips,
          ),
        ),
        if (subtitle != null && subtitle!.isNotEmpty) ...[
          const SizedBox(height: 2),
          Text(
            subtitle!,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: monospaceSubtitle
                ? tokens.monoBody.copyWith(
                    color: subtitleColor,
                    fontSize: 11,
                    height: 1.25,
                  )
                : TextStyle(
                    fontFamily: HerdrTypography.uiFamily,
                    color: subtitleColor,
                    fontSize: 11.5,
                    height: 1.25,
                  ),
          ),
        ],
      ],
    );

    final rowDecoration = BoxDecoration(
      border: Border(
        right: selected
            ? BorderSide(color: tokens.accent, width: 2)
            : BorderSide.none,
        bottom: hasBottomBorder
            ? BorderSide(color: tokens.border)
            : BorderSide.none,
      ),
    );

    final rowPadding = compact
        ? const EdgeInsets.symmetric(horizontal: HerdrSpacing.space10)
        : const EdgeInsets.only(
            left: HerdrSpacing.space14,
            right: HerdrSpacing.space12,
          );

    final mainSemantics = semanticLabel == null
        ? mainColumn
        : Semantics(
            container: true,
            button: onTap != null,
            selected: selected,
            label: semanticLabel,
            onTap: onTap,
            child: ExcludeSemantics(child: mainColumn),
          );

    final Widget content = Container(
      height: rowHeight,
      decoration: rowDecoration,
      padding: rowPadding,
      child: Row(
        children: [
          Expanded(child: mainSemantics),
          if (resolvedTrailing != null) ...[
            const SizedBox(width: HerdrSpacing.space8),
            resolvedTrailing,
          ],
        ],
      ),
    );

    return Material(
      color: bgColor,
      child: onTap == null
          ? content
          : InkWell(
              excludeFromSemantics: semanticLabel != null,
              onTap: onTap,
              child: content,
            ),
    );
  }
}

/// Uniform CLI table row (`surface`, `1px` bottom border, zero `3px` left rail,
/// optional leading status `.dot`, leading/trailing chips, mono metadata, and
/// trailing action slot; `minHeight` `48dp` Portrait/Tablet, `44dp` Landscape).
class HerdrCliRow extends StatelessWidget {
  const HerdrCliRow({
    super.key,
    required this.tone,
    required this.title,
    this.leadingDot = false,
    this.leadingChips = const <HerdrChip>[],
    this.trailingTitleChips = const <HerdrChip>[],
    this.meta,
    this.subtitle,
    this.actions = const <Widget>[],
    this.trailing,
    this.selected = false,
    this.minHeight,
    this.compact,
    this.showBottomBorder,
    this.onTap,
    this.semanticLabel,
  });

  final HerdrTone tone;
  final String title;
  final bool leadingDot;
  final List<HerdrChip> leadingChips;
  final List<HerdrChip> trailingTitleChips;
  final String? meta;
  final String? subtitle;
  final List<Widget> actions;
  final Widget? trailing;
  final bool selected;
  final double? minHeight;
  final bool? compact;
  final bool? showBottomBorder;
  final VoidCallback? onTap;
  final String? semanticLabel;

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    final isCompact = compact ?? isHerdrLandscape(context);
    final resolvedMinHeight = minHeight ?? (isCompact ? 44.0 : 48.0);
    final dotColor = tokens.tonePalette(tone).foreground;
    final bgColor = selected ? tokens.selectedRowSurface : tokens.surface;
    final hasBottomBorder =
        showBottomBorder ?? !_WorkspaceGroupItemScope.isLastChild(context);

    final mainInfoColumn = Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _TitleAndChipsLine(
          leadingDot: leadingDot
              ? Container(width: 6, height: 6, color: dotColor)
              : null,
          leadingChips: leadingChips,
          title: Text(
            title,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontFamily: HerdrTypography.uiFamily,
              color: tokens.fg,
              fontSize: 12.5,
              height: 18 / 12.5,
              fontWeight: FontWeight.w600,
            ),
          ),
          trailingChips: trailingTitleChips,
        ),
        if (meta != null && meta!.isNotEmpty) ...[
          const SizedBox(height: 2),
          Text(
            meta!,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: tokens.monoBody.copyWith(
              color: tokens.muted,
              fontSize: 11,
              height: 1.25,
            ),
          ),
        ],
        if (subtitle != null && subtitle!.isNotEmpty) ...[
          const SizedBox(height: 2),
          Text(
            subtitle!,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontFamily: HerdrTypography.uiFamily,
              color: selected ? tokens.fg : tokens.muted,
              fontSize: 11.5,
              height: 1.25,
            ),
          ),
        ],
      ],
    );

    final rowContent = Container(
      constraints: BoxConstraints(minHeight: resolvedMinHeight),
      decoration: BoxDecoration(
        border: Border(
          right: selected
              ? BorderSide(color: tokens.accent, width: 2)
              : BorderSide.none,
          bottom: hasBottomBorder
              ? BorderSide(color: tokens.border)
              : BorderSide.none,
        ),
      ),
      padding: isCompact
          ? const EdgeInsets.symmetric(
              horizontal: HerdrSpacing.space10,
              vertical: HerdrSpacing.space4,
            )
          : const EdgeInsets.fromLTRB(
              HerdrSpacing.space14,
              HerdrSpacing.space6,
              HerdrSpacing.space12,
              HerdrSpacing.space6,
            ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          Expanded(
            child: semanticLabel == null
                ? mainInfoColumn
                : Semantics(
                    container: true,
                    button: onTap != null,
                    selected: selected,
                    label: semanticLabel,
                    onTap: onTap,
                    child: ExcludeSemantics(child: mainInfoColumn),
                  ),
          ),
          if (actions.isNotEmpty) ...[
            const SizedBox(width: HerdrSpacing.space8),
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                for (var i = 0; i < actions.length; i++) ...[
                  if (i > 0) const SizedBox(width: HerdrSpacing.space6),
                  actions[i],
                ],
              ],
            ),
          ] else if (trailing != null) ...[
            const SizedBox(width: HerdrSpacing.space8),
            trailing!,
          ],
        ],
      ),
    );

    return Material(
      color: bgColor,
      child: onTap == null
          ? rowContent
          : InkWell(
              excludeFromSemantics: semanticLabel != null,
              onTap: onTap,
              child: rowContent,
            ),
    );
  }
}

class _TitleAndChipsLine extends StatelessWidget {
  const _TitleAndChipsLine({
    this.leadingDot,
    this.leadingIcon,
    this.leadingChips = const <Widget>[],
    required this.title,
    this.trailingChips = const <Widget>[],
  });

  final Widget? leadingDot;
  final Widget? leadingIcon;
  final List<Widget> leadingChips;
  final Text title;
  final List<Widget> trailingChips;

  static const double _gap = HerdrSpacing.space6;
  static const double _leadingDotReserve = 6.0 + _gap;
  static const double _leadingIconReserve = 14.0 + _gap;

  ({double keyMin, double desired}) _chipBounds(
    BuildContext context,
    Widget chip,
    HerdrThemeTokens tokens,
    TextDirection dir,
  ) {
    if (chip is HerdrChip) {
      final palette = tokens.tonePalette(chip.tone);
      final inherited = DefaultTextStyle.of(context).style;
      final keyStyle = inherited.merge(
        chipLabelTextStyle(tokens, palette.foreground),
      );
      final valueStyle = inherited.merge(chipValueTextStyle(tokens));
      final keyW = measureTextWidth(
        context,
        chip.label.toUpperCase(),
        keyStyle,
        textDirection: dir,
      );
      final valueW = chip.value == null
          ? 0.0
          : HerdrSpacing.space4 +
                measureTextWidth(
                  context,
                  chip.value!,
                  valueStyle,
                  textDirection: dir,
                );
      final rawKeyMin = 10.0 + keyW + 0.5;
      final rawDesired = 10.0 + keyW + valueW + 0.5;
      return (
        keyMin: rawKeyMin < chip.maxWidth ? rawKeyMin : chip.maxWidth,
        desired: rawDesired < chip.maxWidth ? rawDesired : chip.maxWidth,
      );
    }
    return (keyMin: 32, desired: 96);
  }

  Widget _applyChipBudget(Widget chip, double maxW) {
    if (chip is HerdrChip) {
      return HerdrChip(
        key: chip.key,
        tone: chip.tone,
        label: chip.label,
        value: chip.value,
        maxWidth: maxW < chip.maxWidth ? maxW : chip.maxWidth,
      );
    }
    return ConstrainedBox(
      constraints: BoxConstraints(maxWidth: maxW),
      child: chip,
    );
  }

  @override
  Widget build(BuildContext context) {
    if (leadingDot == null &&
        leadingIcon == null &&
        leadingChips.isEmpty &&
        trailingChips.isEmpty) {
      return title;
    }

    final tokens = context.herdrTheme;
    final dir = Directionality.maybeOf(context) ?? TextDirection.ltr;

    return LayoutBuilder(
      builder: (context, constraints) {
        if (!constraints.hasBoundedWidth) {
          return Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (leadingDot != null) ...[
                leadingDot!,
                const SizedBox(width: _gap),
              ],
              for (final c in leadingChips) ...[c, const SizedBox(width: _gap)],
              if (leadingIcon != null) ...[
                leadingIcon!,
                const SizedBox(width: _gap),
              ],
              Flexible(child: title),
              for (final c in trailingChips) ...[
                const SizedBox(width: _gap),
                c,
              ],
            ],
          );
        }

        final totalW = constraints.maxWidth;
        final dotReserve = leadingDot != null ? _leadingDotReserve : 0.0;
        final iconReserve = leadingIcon != null ? _leadingIconReserve : 0.0;
        final availableForChipsAndTitle = clampDouble(
          totalW - dotReserve - iconReserve,
          0,
          totalW,
        );
        final titleDesired =
            measureTextWidth(
              context,
              title.data ?? '',
              DefaultTextStyle.of(context).style.merge(title.style),
              textDirection: dir,
            ) +
            0.5;

        final leadBounds = [
          for (final c in leadingChips) _chipBounds(context, c, tokens, dir),
        ];
        final leadDesired = leadBounds.isEmpty
            ? 0.0
            : leadBounds.fold<double>(0, (s, b) => s + b.desired) +
                  _gap * leadBounds.length;
        final trailBounds = [
          for (final c in trailingChips) _chipBounds(context, c, tokens, dir),
        ];
        final trailDesired = trailBounds.isEmpty
            ? 0.0
            : trailBounds.fold<double>(0, (s, b) => s + b.desired) +
                  _gap * trailBounds.length;

        // Reserve title AND trailing chip keys before allocating leading values
        // so e.g. API + two long-valued leading chips + trailing LIVE keep all keys + title.
        final trailKeyMinSum = trailBounds.isEmpty
            ? 0.0
            : trailBounds.fold<double>(0, (s, b) => s + b.keyMin) +
                  _gap * trailBounds.length;
        final minTitleReserve = trailBounds.isEmpty
            ? (titleDesired < availableForChipsAndTitle * 0.38
                  ? titleDesired
                  : availableForChipsAndTitle * 0.38)
            : (titleDesired < availableForChipsAndTitle * 0.24
                  ? titleDesired
                  : availableForChipsAndTitle * 0.24);
        final leadBudget = leadBounds.isEmpty
            ? 0.0
            : clampDouble(
                leadDesired,
                0,
                clampDouble(
                  availableForChipsAndTitle - minTitleReserve - trailKeyMinSum,
                  0,
                  availableForChipsAndTitle,
                ),
              );
        final leadAllocs = distributeChipWidths(
          keyMinWidths: [for (final b in leadBounds) b.keyMin],
          desiredWidths: [for (final b in leadBounds) b.desired],
          budget: leadBudget,
          gap: _gap,
        );
        final leadUsed = leadAllocs.isEmpty
            ? 0.0
            : leadAllocs.fold<double>(0, (a, b) => a + b) +
                  _gap * leadAllocs.length;

        final afterLead = clampDouble(
          availableForChipsAndTitle - leadUsed,
          0,
          availableForChipsAndTitle,
        );

        final double titleW;
        if (trailBounds.isEmpty) {
          titleW = afterLead < titleDesired ? afterLead : titleDesired;
        } else if (titleDesired + trailDesired <= afterLead) {
          titleW = titleDesired;
        } else {
          final leftoverForTitle = clampDouble(
            afterLead - trailKeyMinSum,
            0,
            afterLead,
          );
          final minTitleFloor = afterLead * 0.18;
          final cap = leftoverForTitle > minTitleFloor
              ? leftoverForTitle
              : minTitleFloor;
          titleW = titleDesired < cap ? titleDesired : cap;
        }

        final trailBudget = clampDouble(afterLead - titleW, 0, afterLead);
        final trailAllocs = distributeChipWidths(
          keyMinWidths: [for (final b in trailBounds) b.keyMin],
          desiredWidths: [for (final b in trailBounds) b.desired],
          budget: trailBudget,
          gap: _gap,
        );

        return Row(
          children: [
            if (leadingDot != null) ...[
              leadingDot!,
              const SizedBox(width: _gap),
            ],
            for (var i = 0; i < leadingChips.length; i++) ...[
              _applyChipBudget(leadingChips[i], leadAllocs[i]),
              const SizedBox(width: _gap),
            ],
            if (leadingIcon != null) ...[
              leadingIcon!,
              const SizedBox(width: _gap),
            ],
            ConstrainedBox(
              constraints: BoxConstraints(maxWidth: titleW),
              child: title,
            ),
            for (var i = 0; i < trailingChips.length; i++) ...[
              const SizedBox(width: _gap),
              _applyChipBudget(trailingChips[i], trailAllocs[i]),
            ],
          ],
        );
      },
    );
  }
}
