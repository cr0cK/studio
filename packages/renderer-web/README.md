# @studio/renderer-web

The web renderer (FND §3). `renderDocument(input)` draws one state of a page, at a viewport and a theme, as a
static HTML document: React rendered on the server, the token CSS, the fonts and each used kit stylesheet inlined,
no script. Every element it draws carries the `data-studio-*` attributes. A kit component that is missing, fails to
build or throws is replaced by a labeled error box and reported in `failures`. Only the font weights the type
roles use are embedded. With `reference` (HOF §6) the screen is exactly the viewport and clips what is below it, the
layers are anchored to it, and animations, transitions and the caret are off, so the document is what the capture shows.

It runs kit code, so it is called from the render worker of `@studio/critic`, a separate Node process.
