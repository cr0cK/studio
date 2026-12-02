# @studio/renderer-web

The web renderer (FND §3). `renderDocument(input)` draws one state of a page, at a viewport and a theme, as a
static HTML document: React rendered on the server, the token CSS, the fonts and each used kit stylesheet inlined,
no script. Every element it draws carries the `data-studio-*` attributes. A kit component that is missing, fails to
build or throws is replaced by a labeled error box and reported in `failures`.

It runs kit code, so it is called from the render worker of `@studio/critic`, a separate Node process.
