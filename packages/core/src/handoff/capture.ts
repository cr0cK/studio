/** The capture snippets of `HANDOFF.md` (HOF §6), one for each platform. */

export const FLUTTER_CAPTURE = String.raw`import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

// One FontLoader per file: a loader given several files of one family does not return in a widget test.
Future<void> loadFonts(WidgetTester tester, Map<String, List<String>> filesByFamily) async {
  for (final entry in filesByFamily.entries) {
    for (final file in entry.value) {
      final loader = FontLoader(entry.key)
        ..addFont(Future.value(ByteData.sublistView(File(file).readAsBytesSync())));
      await tester.runAsync(loader.load);
    }
  }
}

// Writes shots/<STATE>.<theme>.<viewport id>.png. [width] and [height] are the reference's, in logical pixels.
Future<void> capture(
  WidgetTester tester, {
  required Widget page,
  required String name,
  required double width,
  required double height,
}) async {
  final key = GlobalKey();
  tester.view.physicalSize = Size(width * 2, height * 2);
  tester.view.devicePixelRatio = 2;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(RepaintBoundary(key: key, child: page));
  await tester.runAsync(() async {
    final boundary = key.currentContext!.findRenderObject() as RenderRepaintBoundary;
    final image = await boundary.toImage(pixelRatio: 2);
    expect(image.width, (width * 2).round());
    expect(image.height, (height * 2).round());
    final data = await image.toByteData(format: ui.ImageByteFormat.png);
    File('shots/$name.png').writeAsBytesSync(data!.buffer.asUint8List());
  });
}`;

export const SWIFT_CAPTURE = String.raw`import SwiftUI

// Register each file of tokens/fonts/ first: CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
@MainActor
func capture<Page: View>(_ page: Page, name: String, width: CGFloat, height: CGFloat, dark: Bool) throws {
    let renderer = ImageRenderer(
        content: page
            .frame(width: width, height: height, alignment: .top)
            .environment(\.colorScheme, dark ? .dark : .light)
            .transaction { $0.disablesAnimations = true }
    )
    renderer.scale = 2
    guard let png = renderer.uiImage?.pngData() else { throw CocoaError(.fileWriteUnknown) }
    try png.write(to: URL(fileURLWithPath: "shots/\(name).png"))
}`;

export const WEB_CAPTURE = `import { chromium } from 'playwright';

const browser = await chromium.launch();
// width, height, locale, theme: the reference's size, the locale of model.json, light or dark.
const context = await browser.newContext({
  viewport: { width, height },
  deviceScaleFactor: 2,
  locale,
  colorScheme: theme,
  reducedMotion: 'reduce',
});
const page = await context.newPage();
await page.goto(url); // the state, with its fixtures, and the clock fixed at 2026-01-01T12:00:00Z
await page.evaluate(() => document.fonts.ready);
// The viewport only, named <STATE>.<theme>.<viewport id>.png
await page.screenshot({ path: 'shots/' + name + '.png', animations: 'disabled', caret: 'hide' });
await browser.close();`;
