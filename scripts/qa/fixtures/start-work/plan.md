# notekeep: store, import and page notes

## Why

notekeep replaces an old note app. People move years of notes into it with the importer, and from then on the store file is the only copy of their notes they keep.

## Work

1. A note store backed by one JSON file (`src/store.ts`).
2. A parser for the old app's export format (`src/import.ts`).
3. Paging over a list of notes for the web view (`src/page.ts`).
4. An importer that reads an export file into the store (`src/import.ts`).

## Context

- The importer and the sync job run in the same process and add notes to the same store at the same time.
- Other tools keep note ids in links.
- The old app had a Windows version, and people export from whichever version they have. Someone who never wrote a note in the old app still gets an export file.
- People rerun the importer after an interruption.
- The web view shows each note as a card, and a blank card makes people think a note was lost.
- Page numbers and sizes come straight from the web view's query string.

## Tradeoffs

- One JSON file, rewritten whole on each change: a store holds thousands of notes, not millions.
- No dependencies beyond bun and its standard library.

## Verification

`bun test` passes.
