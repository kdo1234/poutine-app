# Creating kinds

## What a kind is

An object kind is one descriptor, `kinds/<kind>.kind.toml`. `npm run config:generate` (or `npm run generated:fix`, which also regenerates every other stale artifact) reads every descriptor and writes `kinds/kinds.generated.json` and the generated types (`src/domain/kindTypes.generated.ts`, `src/app/kindHooks/*.generated.ts`, and the Swift registry). Those files are written whole. There are no markers in code, and a generated file is never edited by hand.

`KindRecord<K>` is a record as read, `NewRecord<K>` is what code builds, and `recordWithDefaults` is the bridge. No kind has a hand-written record type.

## Add a plain kind

Copy `kinds/examples/bookmark.kind.toml` to `kinds/<kind>.kind.toml`, edit it, and run:

```
npm run kind:new -- kinds/<kind>.kind.toml
```

A plain kind needs no code. `kind:new` checks the descriptor (the generator refuses an unknown key and prints every problem), runs `npm run config:generate`, prints the hook modules the descriptor names that do not exist yet, and runs tsc, `config:check`, `generated:check` and `rules:check`. Commit the descriptor and the generated files it wrote. Every key is shown once in `kinds/examples/everything.kind.toml`.

## Keys

`kinds/examples/everything.kind.toml` holds each key once. Its header comment says which keys are leaving; it does not describe the rest. Those descriptions are the `SPEC` table in `scripts/generate-kinds.mjs`. An unknown key is an error.

| Group | What it holds |
| --- | --- |
| Identity | `kind`, singular and plural labels, `lucideIcon`, `objectIcon`, `sfSymbol`, `storage` (`toml` or `markdown`), `bodyField`, `pluralId`, `hasAssets`, `assetDirectory`, `referenceLabelDateField`, `dragOut` (`asset`), `idStrategy` (`random`, `dated`, `derived` or `minted`), `userCreatable`. |
| `[navigation]` | Sidebar and command placement: `showInSidebar`, `sidebarOrder`, `commandOrder`, `newCommandOrder`, `listSfSymbol`, `advancedOnly`. |
| `[actions]` | `actionBar`, `contextMenu`, `linkedMenu` and `swipe` action ids. |
| `[referenceTarget]` | Whether another kind can create one: `creatable`, and `createFrom` (`displayField` or `namedDraft`). |
| `[sandbox]` | `writable` and `deletable`. |
| `[chat]` | `createFields`, and whether chat may write the kind (`writable`). |
| `[cards]` | `fromSelection`: a card can be made from a selection. |
| `[links]` | `bodyBacklinks`, and `deleteBlockingFields` (a delete is refused while one of these still points here). |
| `[calendar]` | `dateField`: the kind is on the calendar, dated by this field. |
| `[capture]` | Quick-capture `label`, `titleFallbacks`, `defaults` and `swiftConstants`. The Swift cases are written by hand (see Swift capture). |
| `[[saveTransforms]]` | When a save matches `when`, `set`, `clear` or `appendUnique` fields. |
| `[merge]` | `clockGroups`: a clock field and the members that move with it. |
| `[code]` | Modules by layer: `app`, `ui`, `record`, `readModel`, `indexExtras`, `panel`, `hooks` and `modules`. The compiler requires exactly the files named. |
| `[id]` | `shape`: the id pattern. |
| `[panel]` | `chatContextDefaults`, `chatContextExcerptKey`, `indexedFallback` (`persisted` or `always`) and `relatedSections` (`id`, `title`, `objectType`, `backlinks`, `action`). |
| `[list]` | Title field, filters, sort choices, count meta, create templates, presence filters, `readModelFilterFields`, `sortColumns`, `bundled` and `directDraftSave` (the panel saves through the kind's `save`). |
| `[[preview]]` | A dock pill: `id` and `when`. |
| `[poutineView]` | `filters`, `sorts`, `columns` and `contextFilters`. |
| `[readModel]` | SQL shape: `alias`, `indexes`, `title`, `listOrder`, `globalSearch`, `filters` and `computed` columns. |
| `[[fields]]` | One field. Leaf keys (type, label, storage, merge, writer, widget, draft codec and the rest) are the `fields` entry of `SPEC`. |

`[links] deleteBlockingFields` lists the fields that block deleting whatever they point at. Leave the key out and every field counts, including an id written in a body. An empty list counts nothing. A report lists only `routineId`.

A field's `markdown = true` marks text whose file links the path-link index scans; it reaches runtime as `fieldPolicy.<field>.markdown` in `kinds/kinds.generated.json`, read with `markdownFieldsOf(kind)` (`src/domain/markdownFields.ts`).

A field's `writer` is `user` or `machine`. The default is `user`. The base fields (`id`, `createdAt`, `updatedAt`, `pinned`, `archived`) are `machine` and are not AI-writable. `aiWritable` defaults to true on a user field and false on a machine field; setting it true on a machine field is allowed. `aiVisible` defaults to true, and to false when `panelHidden` is true, unless the field sets `aiVisible` itself. `readOnly` is the form only: it needs `writer = "machine"`, and it cannot also be `aiWritable`.

## Add a harder kind

Code a kind needs is one module per layer named in `[code]`: `record`, `readModel`, `app` and `ui`, and `indexExtras`, `panel`, `hooks` or `modules` when the descriptor names them. Each module has a test. The compiler requires exactly the hooks the descriptor declares.

A hook module lives at `src/app/kindHooks/<kind>.<layer>.ts` and ends by satisfying that layer's hook type for that kind, with a sibling test. A save hook stays in `<kind>.save.ts`. How to add a hook (one row, then `CAPABILITIES` or `OVERRIDES` in `scripts/generate-kinds.mjs`, never both) is the comment at the top of `src/app/kindHooks/kindHooks.ts`. A hook module may name another kind's bound hook in a type, and may not hold a literal with two or more kind keys.

## Swift capture

When the descriptor has a `[capture]` table, write these by hand:

- `CaptureTarget` in `ios/PoutineMobileCore/Sources/PoutineCapture/CaptureItem.swift`
- `QuickCaptureObjectKind` in `ios/PoutineMobileCore/Sources/PoutineCapture/QuickCaptureDescriptors.swift`
- `CaptureObjectKind` in `ios/App/App/App/AppShortcuts.swift`
- the `plan(for:)` case in `ios/PoutineMobileCore/Sources/PoutineCapture/CaptureObjectFiles.swift`

## Checks

`kind:new` runs, in order: the generator's key check, `npm run config:generate`, a list of missing `[code]` files, then `npx tsc -b`, `npm run config:check`, `npm run generated:check` and `npm run rules:check`. `config:check` (part of `generated:check`) fails when a generated file drifts. `--skip-checks` stops after the missing-file list.

## Removing a kind

Delete `kinds/<kind>.kind.toml` and the hook modules its `[code]` table named. Run `npm run generated:fix`. Fix what `tsc` names, then commit the descriptor deletion and the regenerated files.
