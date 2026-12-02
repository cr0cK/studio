# HOF-P2 prototype: can `studio compare` tell a faithful implementation from a regression?

HOF-P2's plan asks for this measurement before `compare` is written. The prototype itself is
throwaway and is not in the repository; this file records what it measured, and the decision it led
to (HOF §7: "HOF-P2's prototype may change the default, or make the comparison tiled").

## Setup

- **The page** (`protoPage()` in `packages/cli/src/test-support.ts` rebuilds it): the `settings`
  archetype of the demo model with a `title` and a `body` text, an icon (`notifications`), a primary
  `Button`, and a list of 20 `ListItem` rows, each with a `Status` chip (`info`, `success`,
  `warning`, `danger`, in turn). Two states: `INBOX-LIST`, and `INBOX-DIALOG`, a `Dialog` open over
  it (a `Sheet` at the compact class).
- **The reference**: the FND renderer, `reference` mode of HOF §6, at the `375` viewport in the
  light theme (375 × 812, scale factor 2, 750 × 1624 pixels), without the app layout. The fonts are
  a subset of Liberation Sans (regular, bold; SIL OFL) registered as `Inter`, so that both
  platforms draw with the same outlines.
- **The implementation**: written by hand as a Flutter widget (`Column`, `Row`, `Container`,
  `Text`, `CustomPaint` for the five icons, each path copied from its SVG), using the
  `tokens.dart` that `studio export` generates for this model. Captured as HOF §6 says: a widget
  test with a `RepaintBoundary`, `physicalSize` 750 × 1624, `devicePixelRatio` 2, the fonts loaded
  with `FontLoader`, `toImage(pixelRatio: 2)` inside `runAsync`. Flutter 3.50.1 (`ae9b586f34`),
  Linux.
- **The regressions**, on the list state: row 3 missing (the rows below move up); `primary` swapped
  with `danger` (the button turns red, the `danger` chips turn blue); the list shifted down by 8 px.
  A fourth one, `primary` swapped with `danger` on the dialog state, is recorded for information.
- **The measure**: `compareImages` of `packages/cli/src/compare.ts` (both images flattened over
  opaque white, pixelmatch with `threshold` 0.1, anti-aliased pixels ignored), as a percent of the
  1 218 000 pixels. The tiled variant (16 × 16 tiles, a tile differs when more than 25 % of its
  pixels differ, 4 794 tiles) was measured on the same pairs, for the fallback rule.

## Measurements

| Pair                                                      | Differing pixels, whole image | Tiled               |
| --------------------------------------------------------- | ----------------------------- | ------------------- |
| `INBOX-LIST`, faithful                                    | 2.46 % (30 023 px)            | 2.00 % (96 tiles)   |
| `INBOX-DIALOG`, faithful                                  | 1.67 % (20 311 px)            | 1.21 % (58 tiles)   |
| Regression: row 3 missing                                 | 8.65 % (105 370 px)           | 9.89 % (474 tiles)  |
| Regression: `primary` swapped with `danger`               | 9.25 % (112 623 px)           | 9.22 % (442 tiles)  |
| Regression: list shifted down by 8 px                     | 7.71 % (93 866 px)            | 10.45 % (501 tiles) |
| For information: `primary`/`danger` swapped, dialog state | 12.97 %                       | 13.85 %             |

The differences of the faithful pairs are all the same kind: glyph rasterization (Skia against
Chromium: a text line sits up to one pixel apart, and a chip's label is one to three pixels wider),
and the stroke of the hand-drawn icons. No box is misplaced.

## Verdict

- **The pass rule fails**: "the faithful pair" is the larger of the two, 2.46 %, and it is above
  2 %. The regressions all differ by more (the smallest is 7.71 %).
- **The first fallback applies**: the faithful pair is below every regression, by 5.24 points, at
  least 0.5. The default `--max-diff` becomes the midpoint between the faithful pair and the smallest
  regression: (2.46 + 7.71) / 2 = 5.09, written **5.1 percent** (one decimal, rounded up; it is
  still 2.6 points below the smallest regression).
- **The comparison stays whole-image**: the tiled fallback is not needed. For information, it
  separates the pairs better (2.00 % against 9.22 %, a factor of 4.6, where the whole image gives
  3.1) and is what to switch to if a real agent's implementation proves noisier than this hand-made
  one.
- The plan is not blocked.

## What the prototype also found

- **A layer is anchored to the viewport**: the FND renderer draws a layer over the whole screen, and
  the screen is as high as the page, so on the 20-row page the sheet was at the bottom of a 1 546 px
  document, below the capture. A reference clips the screen to the viewport (`referenceCss`), so the
  sheet, and a scrim, are where the capture sees them.
- **A `FontLoader` given several fonts of one family does not return** inside a widget test (Flutter
  3.50.1): the loader waits forever. One `FontLoader` per file loads them all, and each file keeps
  its own weight. `HANDOFF.md` says so, in its Flutter snippet.
