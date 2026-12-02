# Notes design

## Intent

A calm, two-page notes app: a list of notes grouped by folder, and an editor. Nothing competes
with the text of the notes.

## Decisions

- **D1** (2026-12-02) Notes are listed by folder, one section per folder. [entity:note]
- **D2** (2026-12-02) (proposed) The delete confirmation is a Dialog on expanded and a Sheet on compact. [component:Dialog]
- ~~**D3** (2026-12-02) The editor has a cancel button that dismisses.~~
- **D4** (2026-12-02) The editor's cancel button navigates back to the list. (replaces D3) [page:note-edit]
