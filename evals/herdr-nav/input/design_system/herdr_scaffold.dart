import 'package:material_ui/material_ui.dart';

import 'herdr_buttons.dart';
import 'herdr_theme.dart';

/// Root screen scaffold wired to [HerdrThemeTokens.bg] and [SafeArea].
class HerdrScaffold extends StatelessWidget {
  const HerdrScaffold({
    super.key,
    this.appBar,
    required this.body,
    this.floatingActionButton,
    this.bottomNavigationBar,
    this.backgroundColor,
    this.useSafeArea = true,
  });

  final PreferredSizeWidget? appBar;
  final Widget body;
  final Widget? floatingActionButton;
  final Widget? bottomNavigationBar;
  final Color? backgroundColor;
  final bool useSafeArea;

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    return Scaffold(
      backgroundColor: backgroundColor ?? tokens.bg,
      appBar: appBar,
      body: useSafeArea ? SafeArea(top: appBar == null, child: body) : body,
      floatingActionButton: floatingActionButton,
      bottomNavigationBar: bottomNavigationBar,
    );
  }
}

/// Fixed 3-slot CLI top bar (`38dp` Portrait/Tablet, `32dp` Landscape) with
/// pinned left/right slots and flexible center strip per `NAV.md` §4.1.
class HerdrTopBar extends StatelessWidget implements PreferredSizeWidget {
  const HerdrTopBar({
    super.key,
    this.leading = const <Widget>[],
    this.middle,
    this.trailing = const <Widget>[],
    this.compact = false,
  });

  final List<Widget> leading;
  final Widget? middle;
  final List<Widget> trailing;
  final bool compact;

  double get _height => compact ? 32 : 40;

  @override
  Size get preferredSize => Size.fromHeight(_height);

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    final clampedScaler = MediaQuery.textScalerOf(context)
        .clamp(minScaleFactor: 1.0, maxScaleFactor: 1.3);

    return DecoratedBox(
      decoration: BoxDecoration(
        color: tokens.surface,
        border: Border(bottom: BorderSide(color: tokens.border)),
      ),
      child: SafeArea(
        bottom: false,
        child: MediaQuery(
          data: MediaQuery.of(context).copyWith(textScaler: clampedScaler),
          child: SizedBox(
            height: _height,
            child: LayoutBuilder(
              builder: (context, constraints) {
                final hasLeadingRightBorder =
                    leading.isNotEmpty &&
                    (leading.last is HerdrHostPathButton ||
                        (leading.last is HerdrTopBarCellButton &&
                            (leading.last as HerdrTopBarCellButton)
                                .showRightBorder));
                final leadingWidget = leading.isEmpty
                    ? null
                    : Container(
                        decoration: BoxDecoration(
                          border:
                              (middle != null || trailing.isNotEmpty) &&
                                  !hasLeadingRightBorder
                              ? Border(right: BorderSide(color: tokens.border))
                              : null,
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: leading,
                        ),
                      );
                final trailingWidget = trailing.isEmpty
                    ? null
                    : Container(
                        decoration: BoxDecoration(
                          border: Border(
                            left: BorderSide(color: tokens.border),
                          ),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: trailing,
                        ),
                      );
                if (middle == null && constraints.hasBoundedWidth) {
                  return SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: ConstrainedBox(
                      constraints: BoxConstraints(
                        minWidth: constraints.maxWidth,
                      ),
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [?leadingWidget, ?trailingWidget],
                      ),
                    ),
                  );
                }
                return Row(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    ?leadingWidget,
                    Expanded(child: middle ?? const SizedBox.shrink()),
                    ?trailingWidget,
                  ],
                );
              },
            ),
          ),
        ),
      ),
    );
  }
}

/// Compact telemetry / scope info strip (`32dp` Portrait/Tablet, `26dp` Landscape).
class HerdrTelemetryBar extends StatelessWidget {
  const HerdrTelemetryBar({
    super.key,
    required this.leading,
    this.trailing,
    this.compact = false,
    this.topBorder = false,
    this.bottomBorder = true,
    this.onTap,
    this.semanticLabel,
  });

  final Widget leading;
  final Widget? trailing;
  final bool compact;
  final bool topBorder;
  final bool bottomBorder;
  final VoidCallback? onTap;
  final String? semanticLabel;

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    final barBorder = Border(
      top: topBorder ? BorderSide(color: tokens.border) : BorderSide.none,
      bottom: bottomBorder ? BorderSide(color: tokens.border) : BorderSide.none,
    );
    final inner = Container(
      height: compact ? 26 : 32,
      padding: const EdgeInsets.symmetric(horizontal: HerdrSpacing.space10),
      decoration: onTap == null
          ? BoxDecoration(color: tokens.surface, border: barBorder)
          : BoxDecoration(border: barBorder),
      child: DefaultTextStyle(
        style: tokens.monoBody.copyWith(
          color: tokens.muted,
          fontSize: compact ? 10.5 : 11,
          height: 1.1,
        ),
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        child: Row(
          children: [
            Expanded(child: leading),
            if (trailing != null) ...[
              const SizedBox(width: HerdrSpacing.space6),
              trailing!,
            ],
          ],
        ),
      ),
    );
    if (onTap == null) return inner;
    final interactive = Material(
      color: tokens.surface,
      child: InkWell(
        excludeFromSemantics: semanticLabel != null,
        onTap: onTap,
        child: inner,
      ),
    );
    if (semanticLabel == null) return interactive;
    return Semantics(
      button: true,
      enabled: true,
      label: semanticLabel,
      onTap: onTap,
      child: ExcludeSemantics(child: interactive),
    );
  }
}

/// Bottom peek / jump bar (`32dp` Portrait/Tablet, `26dp` Landscape) per
/// `NAV.md` §4.1–§4.3.
class HerdrPeekBar extends StatelessWidget {
  const HerdrPeekBar({
    super.key,
    required this.leading,
    this.trailing,
    this.onTap,
    this.compact = false,
  });

  final Widget leading;
  final Widget? trailing;
  final VoidCallback? onTap;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    final content = Container(
      height: compact ? 26 : 32,
      padding: const EdgeInsets.symmetric(horizontal: HerdrSpacing.space10),
      decoration: BoxDecoration(
        border: Border(
          top: BorderSide(color: tokens.border),
          bottom: BorderSide(color: tokens.border),
        ),
      ),
      child: DefaultTextStyle(
        style: tokens.monoBody.copyWith(
          color: tokens.fg,
          fontSize: 11,
          height: 1.0,
          fontWeight: FontWeight.w600,
        ),
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        child: Row(
          children: [
            Expanded(child: leading),
            if (trailing != null) ...[
              const SizedBox(width: HerdrSpacing.space8),
              trailing!,
            ],
          ],
        ),
      ),
    );

    return Material(
      color: tokens.surfaceElevated,
      child: onTap == null ? content : InkWell(onTap: onTap, child: content),
    );
  }
}

/// Top app bar styled with `surface` background and `1px` bottom `border`.
class HerdrAppBar extends StatelessWidget implements PreferredSizeWidget {
  const HerdrAppBar({
    super.key,
    required this.title,
    this.subtitle,
    this.leading,
    this.actions,
    this.automaticallyImplyLeading = true,
  });

  final String title;
  final String? subtitle;
  final Widget? leading;
  final List<Widget>? actions;
  final bool automaticallyImplyLeading;

  @override
  Size get preferredSize => const Size.fromHeight(64);

  @override
  Widget build(BuildContext context) {
    final tokens = context.herdrTheme;
    final canPop = ModalRoute.of(context)?.canPop ?? false;
    final resolvedLeading =
        leading ??
        (automaticallyImplyLeading && canPop
            ? HerdrIconButton(
                icon: Icons.chevron_left,
                tooltip: 'Back',
                onPressed: () => Navigator.of(context).maybePop(),
              )
            : null);

    final clampedScaler = MediaQuery.textScalerOf(context)
        .clamp(minScaleFactor: 1.0, maxScaleFactor: 1.3);

    return DecoratedBox(
      decoration: BoxDecoration(
        color: tokens.surface,
        border: Border(bottom: BorderSide(color: tokens.border)),
      ),
      child: SafeArea(
        bottom: false,
        child: MediaQuery(
          data: MediaQuery.of(context).copyWith(textScaler: clampedScaler),
          child: Padding(
            padding: const EdgeInsets.symmetric(
              horizontal: HerdrSpacing.space12,
              vertical: HerdrSpacing.space8,
            ),
            child: Row(
              children: [
                if (resolvedLeading != null) ...[
                  resolvedLeading,
                  const SizedBox(width: HerdrSpacing.space10),
                ],
                Expanded(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: tokens.monoBody.copyWith(
                          color: tokens.fg,
                          fontSize: 15,
                          height: 1.2,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      if (subtitle != null)
                        Text(
                          subtitle!,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: tokens.monoBody.copyWith(
                            color: tokens.muted,
                            fontSize: 11,
                            height: 1.2,
                          ),
                        ),
                    ],
                  ),
                ),
                if (actions != null && actions!.isNotEmpty) ...[
                  const SizedBox(width: HerdrSpacing.space8),
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      for (var i = 0; i < actions!.length; i++) ...[
                        if (i > 0) const SizedBox(width: HerdrSpacing.space6),
                        actions![i],
                      ],
                    ],
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
