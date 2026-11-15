# Freeform Paper Design (Phase 9c, Theme 4.4)

Design doc for the freeform paper mode: draw anywhere on an unconstrained
PencilKit canvas, select a region of ink, assign it an attribute type, and
turn grouped regions into a real object. Grounded in the grid page editor
(`ios/PoutinePlugins/Sources/PoutinePlugins/PaperEditorViewController.swift`,
~5k lines), the freeform editor that shipped beside it
(`ios/PoutinePlugins/Sources/PoutinePlugins/FreeformPaperEditorViewController.swift`,
~1.1k lines; `PoutinePaperPlugin.swift` picks one at open), and the shared page model
(`ios/PoutineMobileCore/Sources/PoutineMobileCore/DigitalPaperPage.swift`,
`src/domain/types.ts` `PaperRecord`).

## Shipped paper contract

Where the shipped editor differs from a decision below:

- **Bridge contract.** The JS <-> native editor contract lives in
  `shared/contracts/paper-editor/*.json` (methods, every message, result and
  event, plus Swift-encoded grid/freeform sidecars). Both sides assert it:
  `src/platform/poutinePaperEditorContract.test.ts` and
  `PaperEditorBridgeContractTests.swift`. Messages and events name the paper
  `paperId` and no other key. The plugin registers `openPaper` (the method JS
  calls). The sidecar's only keys are Swift's `paperId` and row `id`; TS maps
  those and does not read `paperId` or `rowId`. Any other page-ink format is
  refused unread.
- **D4 deviation: stable stroke ids, not a fingerprint remap.** Region
  membership is keyed by stable ids from `DigitalPaperStrokeIdentityTable`: a
  transform- and color-invariant identity key (PencilKit path creation date
  plus untransformed samples) maps to an id persisted per stroke
  (`identityKey` on `DigitalInkStroke`). Lasso move and recolor keep
  membership. A stroke without `identityKey` is not matched to a fingerprint
  id. Sidecar stroke points are exported with the lasso transform applied.
  Region outlines (`boundingPath`) follow ink moved as a whole (P1); HTR
  crops around the member ink's current bounds.
- **Linked rows are tombstoned.** A row with an `objectId` whose regions are
  all gone is carried forward unchanged instead of dropped.
- **Capture.** An armed "Make region" consumes only a single never-seen stroke
  drawn with a touch since the last change (not a move, undo restore, paste,
  or eraser split). Lasso membership uses the non-zero winding rule.
- **Layout is creation-only.** The open message carries the panel's current
  layout (unsaved draft included; the panel also saves it first). Native picks
  the editor from that, then the TOML read at open time; only an inked sidecar
  fixes the layout (`digitalPaperEditorLayout`). The file store refuses a
  sidecar whose layout disagrees with the inked sidecar or the TOML
  (`layoutMismatch`). The panel locks Layout once a sidecar holds ink or
  matches the TOML layout; an empty wrong-editor sidecar does not lock.
- **Vault marker.** `settings/vault-format.json`
  (`shared/contracts/vault-format.json`) records required formats and
  `minAppVersion`. Writing a page sidecar stamps `poutine.paperInk.v2`. A
  build refuses to write when it cannot satisfy the marker, or when the
  sidecar on disk is a different page-ink format.
- **D2 deviation: sibling controller, not a split.** Freeform shipped as its
  own `FreeformPaperEditorViewController` (one `PKCanvasView`, region capture,
  per-region HTR, group → `PaperRow` projection) instead of grid/freeform
  strategy objects inside `PaperEditorViewController`; the grid controller was
  left unchanged. Shared logic lives in PoutineMobileCore.
- Not addressed here: P-M2 rebuild from `strokes`.
  (Overlay/perf P-H2–P-H4 and region undo landed in P1, below.)

## P1 status: ink performance (Phases 1–9 plan slice P1)

The editor's per-event and per-save work is now incremental
(audit `voice-drawing-paper.md` P-H2, P-H3, P-H4, P-M5, P-M6):

- **Shared adapters + cache.** Stroke identity key, fingerprint and
  PKStroke → `DigitalInkStroke` conversion live once in PoutineMobileCore
  (`DigitalPaperPencilKitInk.swift`, used by both editors).
  `DigitalPaperStrokeCache` memoizes them behind cheap probes (path creation
  date, count and samples; transform; ink), so a stroke is keyed, bounded and
  converted once, not on every event and pass.
- **Incremental tracker + region index.** `DigitalPaperFreeformInkTracker`
  turns one cached snapshot per stroke into a change (added, removed,
  moved-with-delta strokes, grown bounds); `DigitalPaperRegionStrokeIndex` and
  `digitalPageFreeformRegionsApplying` visit only regions owning a touched
  stroke. Erased strokes leave their regions (same semantics as the full
  prune, kept as a safety net on save). **Region outlines follow their ink**
  when every remaining member moved by the same lasso delta; a partial move
  keeps the outline. Moving ink never re-runs HTR; only regions that lost
  ink are queued for the staleness check (all regions once on appear).
  Content grows from the change's bounds instead of `drawing.bounds`.
- **Lasso bbox prefilter.** Capture only converts and point-in-polygon tests
  strokes whose bounds meet the lasso's bounds.
- **Overlay.** One outline `CAShapeLayer` plus a chip layer per region;
  `digitalPageRegionOverlayDiff` re-lays out only changed regions. No
  content-sized bitmap.
- **Dirty-flag autosave, compaction, thumbnail.** The 3 s timer writes only
  after an edit (`DigitalPaperAutosaveState`). Sidecar strokes are the cached
  compacted form (`compactedForSidecar`: coordinates rounded to 0.01 pt,
  pressure/tilt to 0.001, then the grid path's simplification) and freeform
  sidecars are encoded without pretty-printing. Encoding and writes run off
  the main actor; `sizeWarning` comes from the written byte count. A final
  save renders `paper/<id>.thumb.webp` (JPEG bytes, 512 px long side, like
  `exportThumbnail`) when the ink changed or none exists. **Format
  unchanged:** same `poutine.paperInk.v2` keys and point fields, so every
  build that reads v2 today reads these (freeform already requires every
  iPad on a current build; the vault-format marker still guards writes).
- **Recognition lifecycle and undo.** Region HTR runs in a
  `DigitalPaperRecognitionTaskRegistry`, closed (all tasks cancelled, new ones
  refused) when the editor disappears. Region add/remove/restore register
  with the canvas undo manager (`digitalPageRemovingRegion` /
  `digitalPageRestoringRegion` bring back the dropped draft row too).
- **Grid editor.** Fingerprints go through the same cache (computed once per
  distinct stroke); stroke → cell lookup uses `DigitalPaperTableGeometry`
  prefix sums (binary search + only the overlapped cells) instead of the
  O(rows · columns) scan, with identical tie-breaking.
- **Measured (2k strokes × 48 points, `swift test` debug build, M-series
  Mac):** per drawing change 81–113 ms → 6–9 ms (append, erase, lasso move of
  a region); autosave 760–820 ms every 3 s on main → ~135 ms warm, only when
  dirty, off main; sidecar 24.7 MB → 5.8 MB. See
  `DigitalPaperFreeformPerfTests.swift` (legacy pipeline replayed as the
  baseline) and `DigitalPaperTableGeometryTests.swift`.
- **Not covered by tests:** Apple Pencil hardware behaviour (latency feel,
  PencilKit's own undo of the consumed lasso-outline stroke) is a
  device check. `PKDrawing` construction crashes inside PencilKit on a macOS
  test host, so the perf tests drive `[PKStroke]`; `PKDrawing.bounds` /
  `dataRepresentation` and the old overlay repaint are not in the numbers.

## Problem

Paper today is grid-structured: a page is a column layout
(`PaperTableLayout`) of typed rows (`DigitalInkRow`, `type: task | note`),
each row a set of cells with per-cell ink, HTR state, and object linkage.
That is excellent for "handwritten task table" capture but hostile to actual
sketching: mind-maps, margin notes, a diagram with two action items circled
in the corner. Users want to write anywhere first and impose structure
afterwards — the reverse of the current flow, where the row type is chosen
before the ink exists.

## Constraints

- iPad/PencilKit remains the only ink editor; Mac/iPhone view (per
  `docs/mobile-ios-architecture.md`).
- Reuse, not fork, the hard-won machinery: stroke fingerprint index, HTR
  debounce + Vision + MLX normalization gates, autosave ordering (ink →
  recognition → linked-object writes), ink compaction, thumbnails, conflict
  copies.
- Sync format stays "TOML object + ink sidecar + thumbnail asset", the same
  file boundary as today (`paper/<id>.toml`, `paper/<id>.ink.json`,
  thumbnail asset).
- Object materialization must flow through the existing patch owners
  (`src/domain/paperSourceLinks.ts`) so task/note field mapping has one
  source of truth.
- Gesture ownership rules from `docs/mobile-ios-architecture.md` apply:
  drawing owns Pencil strokes; no global recognizers fighting ink.

## Decisions

### D1 — Freeform is a subtype of the existing `paper` kind, not a new kind

`PaperRecord` gains `layout: 'grid' | 'freeform'` (default `'grid'`, so every
existing file is valid unchanged) and a `regions` array used only when
freeform. Grid pages keep `rows` exactly as today; freeform pages persist
`rows` as the *materialized projection* of region groups (see D5), so every
downstream consumer — calendar (`CalendarItemKind` includes `paper`), list
panels (`queryPaperReadModelRows`), related sections, `PaperRowsPreview` —
keeps working without knowing about regions.

Alternative considered — new `freeform` kind: rejected. A new kind costs the
full registry surface (schema, rules YAML, panels, lists, preview, actions,
navigation, read-model table, mobile plumbing) and then *still* needs the
paper ink/HTR/autosave machinery, ending as a 90% duplicate. The only
argument for a separate kind is divergent list/filter semantics, and none
exist: both are "a page of ink dated X, linked to project Y, producing
tasks/notes". Subtype-by-field also matches how `rows[].type` already
branches behavior inside one kind.

### D2 — One unconstrained canvas; header metadata collapses to a compact bar

- Freeform mode uses a single `PKCanvasView` with the existing grown content
  size mechanics (the controller already extends content height on draw
  below the fold and starts at `max(4096, …)`); freeform additionally grows
  width, keeping portrait-first scrolling.
- No `headerCanvasView`, no column header overlays, no row separators. Page
  metadata (date, name, project, task, participants) renders as the normal
  typed metadata bar — handwritten header recognition cells are a grid
  feature and are not carried over. This deletes, not ports, a large slice
  of controller complexity for the freeform path.
- The controller splits into a shared core and two layout policies:
  `PaperEditorViewController` keeps canvas/tool/autosave/HTR plumbing; grid
  geometry (rows, cells, column fitting, row materialization-on-draw) and
  freeform geometry (regions) become two strategy objects. This is a
  refactor of the 5.1k-line controller that Phase 6 perf work already
  pointed toward. *(Superseded: see "D2 deviation" above —
  `FreeformPaperEditorViewController.swift` is a sibling controller.)*

### D3 — Region creation is explicit lasso selection, not automatic circle detection

Decision: the user selects ink with the standard PencilKit lasso
(`PKToolPickerLassoItem` is already in the tool picker) and taps a
**"Make region"** action added to the selection callout / an action bar
button, then picks the attribute type from a dropdown (task title, note
body, due date, assignee, urgent, plus "sketch" for keep-as-ink).

Alternatives considered:

- *Automatic circle/enclosure detection* (classify a stroke that closes on
  itself as a region gesture): rejected for v1. It competes with real drawing —
  circles are legitimate ink (diagrams, emphasis) — and violates the
  explicit gesture-ownership policy. False positives are far more costly
  than one extra tap. It can return later as an opt-in assist that only
  *suggests* a region (dashed halo + confirm chip) without consuming the
  stroke.
- *Dedicated region mode button* (modal draw-region tool): rejected;
  the lasso already exists, is familiar, and doubles as region *editing*
  (re-lasso to adjust membership).

> **Implementation note (v1, Phase 9c):** PencilKit exposes no public API to
> read the `PKToolPickerLassoItem` selection (verified against the iOS SDK
> swiftinterface — `PKCanvasView` has no `selectedStrokes` or selection
> delegate). v1 therefore ships the nearest explicit equivalent: the
> **Make region** button arms a one-shot capture mode in which the next
> pencil stroke is consumed as the region outline (never inked) and
> membership is computed by point-in-polygon over existing strokes
> (`digitalPageStrokeIdsInsideBoundingPath`). Selection stays explicit — no
> drawing stroke is ever auto-classified. If a future SDK exposes lasso
> selection contents, the capture mode can be replaced without changing the
> region model.

### D4 — Region model: stroke-set membership + stored bounding path

```swift
public struct DigitalInkRegion: Codable {
  public var id: String                       // region_<shortid>
  public var groupId: String                  // regions with one groupId → one object
  public var attribute: DigitalRegionAttribute // .title, .body, .assignee,
                                               // .dueDate, .urgent, .sketch
  public var strokeIds: [String]              // membership, authoritative
  public var boundingPath: [DigitalInkPoint]  // simplified lasso outline (display + hit test)
  public var extractedText: String
  public var generatedText: String?
  public var recognitionStatus: HandwritingRecognitionStatus
  public var recognitionPhase: HandwritingRecognitionPhase?
  public var lastRecognizedTextStrokeFingerprint: String?
  public var updatedAt: Date
}
```

*Shipped shape:* the struct in `DigitalPaperPage.swift` also carries
`groupType` (task/note for the group) and `recognitionError`; ids are the
stable stroke ids described under "D4 deviation", and the freeform editor
indexes them with `DigitalPaperRegionStrokeIndex` rather than a `.region` case
on the grid's `PaperRecognitionTarget` (which has none).

- **Membership is by stroke id**, with the existing stroke fingerprint index
  reused wholesale: `strokeTargetByFingerprint` maps fingerprints to a
  `PaperRecognitionTarget`, which gains a `.region(regionId)` case beside the
  current cell targets. Dirty-region detection on `canvasViewDrawingDidChange`
  is then the same O(1) lookup the grid uses today, and moving a lassoed
  selection updates membership by fingerprint remap (the delta-remap path
  built for row/column resizes, `remapStrokeTargetIndexForResizedGeometry`
  precedent).
- The bounding path is derived display state (selection outline, tinted
  fill, tap-to-select) — membership never depends on geometry after
  creation, so overlapping regions and strokes-later-added-inside-the-outline
  are unambiguous: a new stroke joins a region only when drawn while the
  region is "active" (selected) or explicitly re-lassoed in.
- Ink stays in the page-level stroke store exactly as today
  (`DigitalInkStroke` in the ink document); regions reference, never own,
  strokes. Erasing a stroke removes it from any region (fingerprint removal
  already flows through the index).

### D5 — Materialization: a region group projects to a `PaperRow`; existing patch owners do the rest

- Regions sharing a `groupId` form one object candidate. The attribute set
  maps onto the existing row cell semantics: `.title` → task name /
  note body lead, `.body` → note body, `.assignee` → fuzzy person lookup,
  `.dueDate` → date-phrase normalization, `.urgent` → yes/no cell rules —
  all of which already exist as per-cell normalizers in the controller
  (Levenshtein person match, date regex, urgent matcher).
- Grouping UI: with a region selected, "Add to object…" lists existing
  groups on the page plus "New task" / "New note". A group chip renders near
  the group's combined bounds showing kind icon + resolved title.
- On save, each group is projected into a `PaperRow`
  (`type`, `title`, `body`, `assigneeId`, `dueDate`, `urgent`,
  `objectId`, `savedObjectFields`) and written into `PaperRecord.rows`. From
  there the **existing** pipeline takes over unchanged:
  `paperRowTaskPatch()` / `paperRowNotePatch()` in
  `src/domain/paperSourceLinks.ts` and
  `linkedObjectUpdatesFromPaperRows()` in
  `src/app/orchestrators/paperOrchestrators.ts` create/update the linked
  task/note with `sourcePaperId`/`sourcePaperRowId` backlinks, and
  `src/app/localIntegrity.ts` keeps validating link integrity.
- Person regions: a `.title` group on a freeform page can also materialize a
  `person` later; v1 limits materialization to task/note, matching the
  current row types, and reserves the attribute enum for extension.

### D6 — Per-region HTR reuses the existing pipeline verbatim

The HTR unit changes from "cell" to "recognition target"; nothing else moves:

- Same 0.5 s debounce after dirty-target marking, same pause while ink input
  is active, same FIFO gates (Vision concurrency 2, MLX normalization 1).
- Rendering: the region's strokes are drawn into an offscreen image cropped
  to the region bounds (the cell snapshot path,
  `performVisionTextRecognition(cgImage:)`, is target-agnostic already).
- Same phase machine (`recognizing → htrWait → htr → normWait → norm →
  recognized/error`), same stale-result rejection via
  `lastRecognizedTextStrokeFingerprint`, same correction-wins rule.
- Attribute-specific normalization dispatches on `attribute` exactly as cell
  normalization dispatches on cell key today.

## Sync Format and Conflicts

- `paper/<id>.toml`: gains `layout = "freeform"`; `rows` remain the
  materialized projection (so Mac/iPhone viewers and the read model need no
  region awareness in v1). Regions themselves live in the ink sidecar.
- `paper/<id>.ink.json` (`DigitalPaperInkDocument`, `poutine.paperInk.v2`
  for grid and freeform): `layout` is `grid` or `freeform`. Freeform adds
  `strokes` and `regions`; grid keeps `tableLayout` and `headerCells`.
- Thumbnails and ink compaction (stroke simplification, size warnings)
  as for grid pages (freeform since P1; see "P1 status").
- Conflicts follow the existing page policy: region-level edits on different
  regions merge (regions are ided units like rows); same-region ink changed
  on two devices → page conflict copy, never raw markers. The TOML `rows`
  projection conflicts resolve through the structured field merge as today.

## One format

- Grid and freeform pages write `poutine.paperInk.v2`. `layout` says which.
  A sidecar in any other page-ink format is refused and left unread.
- Mac/iPhone viewers render the ink drawing plus the projected rows.
- Creation UI: "New paper" gains a grid/freeform choice (generated
  navigation/action metadata, not panel-local code).

## Test Strategy

- Swift unit: region membership under stroke add/erase/move (fingerprint
  remap), group→row projection for every attribute combination, grid and
  freeform round-trip of the one page-ink format and refusal of any other,
  HTR target dispatch parity (cell vs region produce identical pipeline
  calls for identical ink).
- TS unit: `PaperRecord` with `layout: 'freeform'` through serialization,
  read-model rows, preview builders; `paperRowTaskPatch`/`paperRowNotePatch`
  fed from projected rows (should be zero-diff — assert it).
- Editor integration (existing paper-editor harness): lasso → make region →
  assign → group → materialize → task exists with backlinks; autosave
  ordering (ink checkpoint before recognition before object writes)
  preserved in freeform; undo of a materialization backs out the page edit.
- Perf: 2k-stroke freeform page — dirty-region marking stays O(changed
  strokes); no full index rebuild on region create (it is a target remap).
  Implemented in P1 (`DigitalPaperFreeformPerfTests.swift`): expensive work is
  O(changed strokes/regions) over an O(strokes) cached hash pass.

## Phased Implementation Plan

| Step | Work | Size |
|---|---|---|
| 1 | Model + formats: `layout`, `DigitalInkRegion`, ink v2 read/write + guards, TS `PaperRecord.layout` | M |
| 2 | Freeform canvas (no header/rows) behind the subtype — shipped as the sibling `FreeformPaperEditorViewController` instead of a controller split | L |
| 3 | Lasso → "Make region" → attribute dropdown; region outlines/selection; fingerprint target `.region` case | L |
| 4 | Per-region HTR through the existing pipeline + attribute normalizers | M |
| 5 | Grouping UI + row projection + materialization through existing patch owners; undo record | M |
| 6 | Creation choice, Mac/iPhone viewer polish, conflict-copy handling for regions | M |
| 7 | Later: region-suggestion assist (enclosure detection as opt-in hint), person materialization | M |

Step 2 was the risk center (touching the large controller); shipping freeform
as a sibling controller kept the grid path byte-identical without the split.
