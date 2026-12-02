import 'package:material_ui/material_ui.dart';

import 'chip_layout_metrics.dart';
import 'herdr_buttons.dart';
import 'herdr_feedback.dart';
import 'herdr_theme.dart';

/// Shared `0px` CLI modal dialog surface (`3px` top accent or danger rule)
/// with explicit [PopScope] dismissal control for TOFU, auth check, and
/// confirmation modals.
class HerdrModalDialog extends StatelessWidget {
  const HerdrModalDialog({
    super.key,
    required this.title,
    this.badgeTone,
    this.badgeLabel,
    required this.child,
    this.actions = const <Widget>[],
    this.dismissible = false,
    this.destructive = false,
  });

  final String title;
  final HerdrTone? badgeTone;
  final String? badgeLabel;
  final Widget child;
  final List<Widget> actions;
  final bool dismissible;
  final bool destructive;

  static Future<T?> show<T>({
    required BuildContext context,
    required WidgetBuilder builder,
    bool barrierDismissible = false,
  }) {
    return showDialog<T>(
      context: context,
      barrierDismissible: barrierDismissible,
      builder: builder,
    );
  }

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    final isDanger = destructive || badgeTone == HerdrTone.danger;
    final topRuleColor = isDanger ? tokens.danger : tokens.accent;
    final topRuleWidth = isDanger ? 3.0 : 2.0;
    final maxDialogHeight = MediaQuery.sizeOf(context).height - 32;

    final rawTitleStyle = tokens.monoBody.copyWith(
      color: tokens.fg,
      fontSize: 15,
      height: 1.25,
      fontWeight: FontWeight.w700,
    );
    final dialogBaseStyle =
        Theme.of(context).textTheme.bodyMedium ?? const TextStyle();
    final textScaler = MediaQuery.textScalerOf(context);
    final dir = Directionality.maybeOf(context) ?? TextDirection.ltr;
    final iconTheme = IconTheme.of(context);
    final resolvedIconSize = (iconTheme.applyTextScaling ?? false)
        ? textScaler.scale(16.0)
        : 16.0;

    final isLandscape = isHerdrLandscape(context);
    final defaultBtnMinH = isLandscape ? 32.0 : 40.0;

    double estimateChromeHeight(double dialogWidth) {
      final innerW = dialogWidth - HerdrSpacing.space14 * 2;
      final safeInnerW = innerW > 80 ? innerW : 80.0;
      final titlePainter = TextPainter(
        text: TextSpan(
          text: title,
          style: dialogBaseStyle.merge(rawTitleStyle),
        ),
        textDirection: dir,
        textScaler: textScaler,
      )..layout(maxWidth: safeInnerW);
      final titleHeight = titlePainter.height;
      titlePainter.dispose();

      var badgeH = 0.0;
      if (badgeTone != null && badgeLabel != null) {
        final badgeStyle = dialogBaseStyle.merge(
          tokens.monoBody.copyWith(
            fontSize: 10,
            height: 1.2,
            fontWeight: FontWeight.w700,
            letterSpacing: 0.4,
          ),
        );
        final badgePainter = TextPainter(
          text: TextSpan(text: badgeLabel, style: badgeStyle),
          textDirection: dir,
          textScaler: textScaler,
        )..layout(maxWidth: safeInnerW > 14 ? safeInnerW - 14 : safeInnerW);
        badgeH = badgePainter.height + 6.0 + HerdrSpacing.space8;
        badgePainter.dispose();
      }

      final headerH =
          HerdrSpacing.space14 + HerdrSpacing.space10 + badgeH + titleHeight;

      var actionsH = 0.0;
      if (actions.isNotEmpty) {
        double actionHeight(Widget action, double colW) {
          final ({String label, bool compact, bool hasIcon})? meta =
              switch (action) {
                HerdrPrimaryButton(:final label, :final compact, :final icon) =>
                  (label: label, compact: compact, hasIcon: icon != null),
                HerdrSecondaryButton(
                  :final label,
                  :final compact,
                  :final icon,
                ) =>
                  (label: label, compact: compact, hasIcon: icon != null),
                HerdrDangerButton(:final label, :final compact, :final icon) =>
                  (label: label, compact: compact, hasIcon: icon != null),
                HerdrDangerOutlineButton(
                  :final label,
                  :final compact,
                  :final icon,
                ) =>
                  (label: label, compact: compact, hasIcon: icon != null),
                _ => null,
              };
          if (meta == null) {
            final fallback = textScaler.scale(defaultBtnMinH) * 2;
            return defaultBtnMinH > fallback ? defaultBtnMinH : fallback;
          }
          final effectiveCompact = meta.compact || isLandscape;
          final btnFloor = effectiveCompact ? 32.0 : defaultBtnMinH;
          final pad = herdrButtonPadding(compact: effectiveCompact);
          final iconReserve = meta.hasIcon
              ? (resolvedIconSize + HerdrSpacing.space6)
              : 0.0;
          final labelMaxW = colW - pad.horizontal - iconReserve;
          final btnStyle = herdrButtonTextStyle(
            tokens,
            compact: effectiveCompact,
          );
          final p = TextPainter(
            text: TextSpan(text: meta.label, style: btnStyle),
            textDirection: dir,
            textScaler: textScaler,
          )..layout(maxWidth: labelMaxW > 1 ? labelMaxW : 1);
          final contentH = meta.hasIcon && resolvedIconSize > p.height
              ? resolvedIconSize
              : p.height;
          final h = contentH + pad.vertical + 2.0;
          p.dispose();
          return btnFloor > h ? btnFloor : h;
        }

        final rowCount = (actions.length + 1) ~/ 2;
        var totalRowsH = 0.0;
        for (var i = 0; i < actions.length; i += 2) {
          final hasSecond = i + 1 < actions.length;
          final rowColW = hasSecond
              ? (safeInnerW - HerdrSpacing.space8) / 2
              : safeInnerW;
          final h1 = actionHeight(actions[i], rowColW);
          final h2 = hasSecond ? actionHeight(actions[i + 1], rowColW) : 0.0;
          totalRowsH += h1 > h2 ? h1 : h2;
        }
        actionsH =
            HerdrSpacing.space14 * 2 +
            totalRowsH +
            (rowCount - 1) * HerdrSpacing.space8 +
            1.0;
      }
      // Reserve >= 64dp for scrollable body before pinning header & actions.
      return topRuleWidth + headerH + 1.0 + actionsH + 64.0;
    }

    final headerWidget = Padding(
      padding: const EdgeInsets.fromLTRB(
        HerdrSpacing.space14,
        HerdrSpacing.space14,
        HerdrSpacing.space14,
        HerdrSpacing.space10,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          if (badgeTone != null && badgeLabel != null) ...[
            Align(
              alignment: Alignment.centerLeft,
              child: HerdrStatusPill(tone: badgeTone!, label: badgeLabel!),
            ),
            const SizedBox(height: HerdrSpacing.space8),
          ],
          Text(title, style: rawTitleStyle),
        ],
      ),
    );

    const bodyPadding = EdgeInsets.all(HerdrSpacing.space14);
    final actionsBlock = actions.isEmpty
        ? null
        : Padding(
            padding: const EdgeInsets.all(HerdrSpacing.space14),
            child: _DialogActionsGrid(actions: actions),
          );

    return PopScope(
      canPop: dismissible,
      child: Dialog(
        backgroundColor: tokens.surface,
        surfaceTintColor: Colors.transparent,
        insetPadding: const EdgeInsets.all(HerdrSpacing.space16),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(tokens.radiusModal),
        ),
        clipBehavior: Clip.antiAlias,
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxWidth: 420,
            maxHeight: maxDialogHeight > 0 ? maxDialogHeight : 420,
          ),
          child: LayoutBuilder(
            builder: (context, constraints) {
              final dialogW = constraints.maxWidth.isFinite
                  ? constraints.maxWidth
                  : 420.0;
              final useUnifiedScroll =
                  constraints.maxHeight < estimateChromeHeight(dialogW);
              final framedBody = DecoratedBox(
                decoration: BoxDecoration(
                  border: Border(
                    left: BorderSide(color: tokens.border),
                    right: BorderSide(color: tokens.border),
                    bottom: BorderSide(color: tokens.border),
                  ),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (useUnifiedScroll)
                      Flexible(
                        child: SingleChildScrollView(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              headerWidget,
                              Divider(
                                height: 1,
                                thickness: 1,
                                color: tokens.border,
                              ),
                              Padding(padding: bodyPadding, child: child),
                              if (actionsBlock != null) ...[
                                Divider(
                                  height: 1,
                                  thickness: 1,
                                  color: tokens.border,
                                ),
                                actionsBlock,
                              ],
                            ],
                          ),
                        ),
                      )
                    else ...[
                      headerWidget,
                      Divider(height: 1, thickness: 1, color: tokens.border),
                      Flexible(
                        child: SingleChildScrollView(
                          padding: bodyPadding,
                          child: child,
                        ),
                      ),
                      if (actionsBlock != null) ...[
                        Divider(height: 1, thickness: 1, color: tokens.border),
                        actionsBlock,
                      ],
                    ],
                  ],
                ),
              );

              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(height: topRuleWidth, color: topRuleColor),
                  Flexible(child: framedBody),
                ],
              );
            },
          ),
        ),
      ),
    );
  }
}

/// Shared `0px` CLI bottom sheet (`2px` top `accent` rule, or `3px` `danger`,
/// pinned header + scrollable body constrained for Landscape `844x390` safety)
/// per `NAV.md` §4.1.
class HerdrBottomSheet extends StatelessWidget {
  const HerdrBottomSheet({
    super.key,
    required this.header,
    required this.body,
    this.dangerAccent = false,
    this.maxWidth,
    this.maxHeightFactor,
  });

  final Widget header;
  final Widget body;
  final bool dangerAccent;

  /// Fallback max width when rendered standalone outside [HerdrBottomSheet.show].
  /// When opened via [HerdrBottomSheet.show], both route and sheet use the
  /// route's width cap.
  final double? maxWidth;
  final double? maxHeightFactor;

  static Future<T?> show<T>({
    required BuildContext context,
    required WidgetBuilder builder,
    bool isDismissible = true,
    double maxWidth = 620,
  }) {
    return showModalBottomSheet<T>(
      context: context,
      isScrollControlled: true,
      isDismissible: isDismissible,
      enableDrag: isDismissible,
      constraints: BoxConstraints(maxWidth: maxWidth),
      backgroundColor: Colors.transparent,
      barrierColor: Colors.black54,
      shape: const RoundedRectangleBorder(),
      builder: (ctx) => _HerdrBottomSheetMaxWidthScope(
        maxWidth: maxWidth,
        child: builder(ctx),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    final size = MediaQuery.sizeOf(context);
    final isLandscape = size.width >= 600 && size.height < 500;
    final resolvedMaxHeightFactor =
        maxHeightFactor ?? (isLandscape ? 0.92 : 0.85);
    final topColor = dangerAccent ? tokens.danger : tokens.accent;
    final topWidth = dangerAccent ? 3.0 : 2.0;
    final resolvedMaxWidth =
        _HerdrBottomSheetMaxWidthScope.maybeOf(context) ?? maxWidth ?? 620;

    return SafeArea(
      top: false,
      child: Align(
        alignment: Alignment.bottomCenter,
        heightFactor: 1.0,
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxWidth: resolvedMaxWidth,
            maxHeight: size.height * resolvedMaxHeightFactor,
          ),
          child: Material(
            color: tokens.surface,
            shape: const RoundedRectangleBorder(),
            clipBehavior: Clip.antiAlias,
            child: DecoratedBox(
              decoration: BoxDecoration(
                border: Border(
                  left: BorderSide(color: tokens.border),
                  right: BorderSide(color: tokens.border),
                ),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Container(height: topWidth, color: topColor),
                  header,
                  Flexible(child: SingleChildScrollView(child: body)),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _HerdrBottomSheetMaxWidthScope extends InheritedWidget {
  const _HerdrBottomSheetMaxWidthScope({
    required this.maxWidth,
    required super.child,
  });

  final double maxWidth;

  static double? maybeOf(BuildContext context) => context
      .dependOnInheritedWidgetOfExactType<_HerdrBottomSheetMaxWidthScope>()
      ?.maxWidth;

  @override
  bool updateShouldNotify(_HerdrBottomSheetMaxWidthScope oldWidget) =>
      oldWidget.maxWidth != maxWidth;
}

/// Horizontal alignment on wide viewports (`>= 600dp`) for [HerdrTopSheet].
enum HerdrTopSheetAlignment { start, center, end }

/// Top-anchored `0px` CLI overlay sheet (`gap === 0` directly beneath
/// `HerdrTopBar`, `2px` bottom `accent` or `danger` rule, un-dimmed topbar
/// with transparent `showGeneralDialog` barrier + inset visual scrim) per
/// `NAV.md` §4.1.
class HerdrTopSheet extends StatelessWidget {
  const HerdrTopSheet({
    super.key,
    required this.header,
    required this.body,
    this.footer,
    this.dangerAccent = false,
    this.alignment = HerdrTopSheetAlignment.center,
    this.maxWidth,
  });

  final Widget header;
  final Widget body;
  final Widget? footer;
  final bool dangerAccent;
  final HerdrTopSheetAlignment alignment;
  final double? maxWidth;

  static ({
    bool isLandscape,
    bool isWide,
    double topOffset,
    double maxWidth,
    Alignment resolvedAlignment,
  })
  _resolveMetrics(
    BuildContext context, {
    required HerdrTopSheetAlignment alignment,
    double? maxWidth,
    double? topBarHeight,
  }) {
    final size = MediaQuery.sizeOf(context);
    final isLandscape = size.width >= 600 && size.height < 500;
    final resolvedTopBarHeight = topBarHeight ?? (isLandscape ? 32.0 : 40.0);
    final safeTop = MediaQuery.paddingOf(context).top;
    final topOffset = safeTop + resolvedTopBarHeight;
    final isWide = size.width >= 600;
    final resolvedMaxWidth =
        maxWidth ??
        (switch (alignment) {
          HerdrTopSheetAlignment.start => 420.0,
          HerdrTopSheetAlignment.center => 560.0,
          HerdrTopSheetAlignment.end => 440.0,
        });
    final resolvedAlignment = !isWide
        ? Alignment.topCenter
        : switch (alignment) {
            HerdrTopSheetAlignment.start => Alignment.topLeft,
            HerdrTopSheetAlignment.center => Alignment.topCenter,
            HerdrTopSheetAlignment.end => Alignment.topRight,
          };
    return (
      isLandscape: isLandscape,
      isWide: isWide,
      topOffset: topOffset,
      maxWidth: isWide ? resolvedMaxWidth : double.infinity,
      resolvedAlignment: resolvedAlignment,
    );
  }

  static Future<T?> show<T>({
    required BuildContext context,
    required WidgetBuilder builder,
    bool isDismissible = true,
    HerdrTopSheetAlignment alignment = HerdrTopSheetAlignment.center,
    double? maxWidth,
    double? topBarHeight,
  }) {
    final disableAnimations = MediaQuery.disableAnimationsOf(context);

    return showGeneralDialog<T>(
      context: context,
      barrierDismissible: isDismissible,
      barrierLabel: 'Dismiss',
      barrierColor: Colors.transparent,
      transitionDuration: disableAnimations
          ? Duration.zero
          : const Duration(milliseconds: 180),
      pageBuilder: (dialogCtx, _, _) => Builder(
        builder: (innerCtx) {
          final metrics = _resolveMetrics(
            innerCtx,
            alignment: alignment,
            maxWidth: maxWidth,
            topBarHeight: topBarHeight,
          );
          return _HerdrTopSheetScope(
            alignment: alignment,
            maxWidth: metrics.maxWidth,
            topOffset: metrics.topOffset,
            isWide: metrics.isWide,
            isLandscape: metrics.isLandscape,
            child: builder(innerCtx),
          );
        },
      ),
      transitionBuilder: (dialogCtx, animation, _, child) {
        final metrics = _resolveMetrics(
          dialogCtx,
          alignment: alignment,
          maxWidth: maxWidth,
          topBarHeight: topBarHeight,
        );
        final curved = CurvedAnimation(
          parent: animation,
          curve: Curves.easeOutCubic,
          reverseCurve: Curves.easeInCubic,
        );
        final slideAnimation = Tween<Offset>(
          begin: const Offset(0, -0.08),
          end: Offset.zero,
        ).animate(curved);

        return Stack(
          children: [
            Positioned(
              top: metrics.topOffset,
              left: 0,
              right: 0,
              bottom: 0,
              child: IgnorePointer(
                child: FadeTransition(
                  opacity: curved,
                  child: const ColoredBox(color: Color(0x8C000000)),
                ),
              ),
            ),
            Positioned(
              top: metrics.topOffset,
              left: 0,
              right: 0,
              bottom: 0,
              child: Align(
                alignment: metrics.resolvedAlignment,
                child: SlideTransition(position: slideAnimation, child: child),
              ),
            ),
          ],
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    final size = MediaQuery.sizeOf(context);
    final viewInsetsBottom = MediaQuery.viewInsetsOf(context).bottom;
    final scope = _HerdrTopSheetScope.maybeOf(context);
    final isLandscape =
        scope?.isLandscape ?? (size.width >= 600 && size.height < 500);
    final isWide = scope?.isWide ?? (size.width >= 600);
    final topOffset = scope?.topOffset ?? 0.0;
    final resolvedAlignment = scope?.alignment ?? alignment;
    final defaultWideWidth = switch (resolvedAlignment) {
      HerdrTopSheetAlignment.start => 420.0,
      HerdrTopSheetAlignment.center => 560.0,
      HerdrTopSheetAlignment.end => 440.0,
    };
    final resolvedMaxWidth =
        scope?.maxWidth ??
        (isWide ? (maxWidth ?? defaultWideWidth) : double.infinity);

    final availableHeight = (size.height - topOffset - viewInsetsBottom).clamp(
      0.0,
      size.height,
    );
    final maxHeight = isLandscape ? availableHeight : availableHeight * 0.92;
    final bottomRuleColor = dangerAccent ? tokens.danger : tokens.accent;

    final Border? sideBorders;
    if (!isWide) {
      sideBorders = null;
    } else {
      sideBorders = switch (resolvedAlignment) {
        HerdrTopSheetAlignment.start => Border(
          right: BorderSide(color: tokens.border),
        ),
        HerdrTopSheetAlignment.center => Border(
          left: BorderSide(color: tokens.border),
          right: BorderSide(color: tokens.border),
        ),
        HerdrTopSheetAlignment.end => Border(
          left: BorderSide(color: tokens.border),
        ),
      };
    }

    return ConstrainedBox(
      constraints: BoxConstraints(
        maxWidth: resolvedMaxWidth,
        maxHeight: maxHeight,
      ),
      child: Material(
        color: tokens.surface,
        shape: const RoundedRectangleBorder(),
        clipBehavior: Clip.antiAlias,
        child: DecoratedBox(
          decoration: BoxDecoration(border: sideBorders),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              header,
              Flexible(child: SingleChildScrollView(child: body)),
              ?footer,
              Container(height: 2, color: bottomRuleColor),
            ],
          ),
        ),
      ),
    );
  }
}

class _HerdrTopSheetScope extends InheritedWidget {
  const _HerdrTopSheetScope({
    required this.alignment,
    required this.maxWidth,
    required this.topOffset,
    required this.isWide,
    required this.isLandscape,
    required super.child,
  });

  final HerdrTopSheetAlignment alignment;
  final double maxWidth;
  final double topOffset;
  final bool isWide;
  final bool isLandscape;

  static _HerdrTopSheetScope? maybeOf(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<_HerdrTopSheetScope>();

  @override
  bool updateShouldNotify(_HerdrTopSheetScope oldWidget) =>
      oldWidget.alignment != alignment ||
      oldWidget.maxWidth != maxWidth ||
      oldWidget.topOffset != topOffset ||
      oldWidget.isWide != isWide ||
      oldWidget.isLandscape != isLandscape;
}

class _DialogActionsGrid extends StatelessWidget {
  const _DialogActionsGrid({required this.actions});

  final List<Widget> actions;

  @override
  Widget build(BuildContext context) {
    final rows = <Widget>[];
    for (var i = 0; i < actions.length; i += 2) {
      final hasSecond = i + 1 < actions.length;
      if (i > 0) {
        rows.add(const SizedBox(height: HerdrSpacing.space8));
      }
      rows.add(
        Row(
          children: [
            Expanded(child: actions[i]),
            if (hasSecond) ...[
              const SizedBox(width: HerdrSpacing.space8),
              Expanded(child: actions[i + 1]),
            ],
          ],
        ),
      );
    }
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: rows,
    );
  }
}
