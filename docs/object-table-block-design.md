# Object-Table & Chart Blocks (`poutine-view`) — Design

> **Status: built.** Rollups and chart series are SQL
> aggregates over every matching row (`queryAggregateRollup`), not JS math
> over the displayed page; the sections below describe that behavior.

Phase 11 / Theme 8. This document specifies the fenced-block format for saved
read-model queries embedded in markdown bodies, the YAML schema and its
validation rules, rollup semantics, chart rendering, and how blocks integrate
with the markdown editor and report read view.

## Principles

- **A block is a saved query, not data.** The block stores a read-model query
  specification (kind, filters, sort, columns, limit, view, rollups). Result
  rows are always fetched live from the SQLite read model
  (`queryReadModelRows` → the index's `queryListRows`, behind the read-model owner boundary) — object data is
  never duplicated into the note body.
- **Plain text on disk.** Blocks are stored as ordinary fenced code blocks
  with the `poutine-view` language inside note/report markdown bodies, so
  they sync, diff, and merge as plain text with zero changes to persistence,
  LAN sync, or conflict handling.
- **Read-only v1.** Result rows are not editable inline. Editing the query
  means editing the YAML ("Edit query" swaps the rendered view for a plain
  text editor of the block contents).
- **Never crash the editor.** An invalid block renders an inline error card
  listing every validation message; the editor, the surrounding document, and
  the raw block text remain fully intact and editable.
- **No new runtime dependencies.** YAML parsing reuses `js-yaml` (already a
  dependency); charts are hand-rolled SVG primitives following the repo's
  existing hand-rolled UI approach; colors come from theme tokens.

## Block format

A fenced code block whose language is `poutine-view` and whose body is a YAML
mapping:

    ```poutine-view
    kind: task
    title: Open tasks
    filters:
      status: notDone
    sort:
      - field: dueDate
        direction: asc
    columns: [name, dueDate, status]
    limit: 50
    view: table
    ```

## YAML schema

| Key       | Type                          | Required | Default                | Notes |
|-----------|-------------------------------|----------|------------------------|-------|
| `kind`    | enum                          | yes      | —                      | One of `task`, `note`, `project`, `person`, `transcript`, `paper`, `source`, `schedule`, `report`. |
| `title`   | string                        | no       | none                   | Header shown above the rendered view. |
| `search`  | string                        | no       | `''`                   | Read-model FTS search string. |
| `filters` | mapping of key → value        | no       | `{}`                   | Keys validated against the per-kind allowlist below. Values are strings, numbers (coerced to string), or booleans, and — for fields whose read-model type is narrower than "any string" (`hasOpenTasks`, `enabled`, `due`, `mode`, `priority`, `archive`, task `status`, …) — validated/coerced against that field's exact value schema (`filterValueKindByKindAndField` in `src/domain/poutineViewBlock.ts`): a boolean is normalized to the enum the field actually expects (e.g. `hasOpenTasks: true` → `"yes"`, `enabled: false` → `"no"`) and a value outside the field's allowed set is a validation error rather than silently matching nothing or (for real boolean fields such as `archived`) being read as truthy no matter what string it is. |
| `sort`    | list of `{ field, direction }`| no       | read-model default     | `field` validated against the per-kind sort allowlist; `direction` is `asc` (default) or `desc`. |
| `columns` | list of strings               | no       | per-kind default       | Row field keys rendered as table columns. Unknown keys render empty cells (soft failure) so blocks stay portable across schema evolution. |
| `limit`   | integer 1–200                 | no       | `50`                   | First page size. The table shows that many rows, the "N of M" total count, and a **Show 50 more** button that adds the next 50 rows (N18; no hard row cap). Editing the block starts over at `limit`. |
| `view`    | enum                          | no       | `table`                | `table`, `bar`, `line`, or `pie`. Chart views **require** a `group-by` rollup (validation error otherwise). |
| `rollups` | list of rollup mappings       | no       | `[]`                   | See below. |

Unknown top-level keys are validation errors (catches typos like `filter:`).

### Filter allowlists (authorable keys per kind)

These mirror the read-model filter types in
`src/services/readModel/types.ts`, minus the execution-context keys `today`
and `currentUserId`, which are injected by the query service at run time and
are never authored (a block must render the same query for every device and
day; "today"-relative filters use the `due` bucket filter instead).

- `task`: `id`, `assigneeId`, `dueDate`, `dueFrom`, `dueTo`, `due`, `mode`,
  `parentTaskId`, `sourceId`, `sourcePaperId`, `sourceChatId`,
  `sourceChatMessageId`, `priority`, `projectId`, `transcriptId`, `status`,
  `hasRecurrence`, `recurrenceSourceId`, `archive`
- `note`: `id`, `taskId`, `personId`, `projectId`, `transcriptId`,
  `sourceId`, `sourcePaperId`, `sourceChatId`, `sourceChatMessageId`,
  `updatedFrom`, `updatedTo`, `archive`
- `project`: `id`, `personId`, `ownerId`, `parentProjectId`, `hasOpenTasks`,
  `hasUrgentOpenTasks`, `hasOverdueTasks`, `hasTranscripts`, `hasNotes`,
  `pinned`, `archive`
- `person`: `id`, `archive`, `hasOpenTasks`, `hasUrgentOpenTasks`,
  `projectRole`, `hasTranscripts`, `hasNotes`, `hasOverdueTasks`
- `transcript` / `paper`: `id`, `archive`, `projectId`, `taskId`,
  `participantId`, `dateFrom`, `dateTo`, `hasOpenTasks`,
  `hasUrgentOpenTasks`
- `source`: `id`, `archive`, `projectId`, `mediaType`
- `schedule`: `id`, `archive`, `enabled`
- `report`: `id`, `archive`, `routineId`, `status`

If the block does not set `archive`, the query defaults to
`archive: active`.

### Sort-field allowlists

Mirrors `ReadModelListSortFieldsByKind`, e.g. `task`: `createdAt`,
`updatedAt`, `dueDate`, `name`, `status`, `sequence`. The runtime allowlists
in `src/domain/poutineViewBlock.ts` are `satisfies`-checked against the
read-model types so they cannot drift silently.

### Default columns per kind

`task`: `name, dueDate, status` · `note`: `body, updatedAt` · `project`:
`name, updatedAt` · `person`: `name, updatedAt` · `transcript`/`paper`:
`name, date` · `source`: `name, mediaType` · `schedule`: `name, enabled` ·
`report`: `title, generatedAt`.

### Rollups

```yaml
rollups:
  - op: count                    # number of result rows
  - op: sum                      # numeric sum of a field over result rows
    field: openSubtaskCount
  - op: group-by                 # bucket rows by a field value
    field: status
    sum: openSubtaskCount        # optional: per-group value = sum(field);
                                 # omitted: per-group value = row count
```

- `count` → a SQL `COUNT(*)` over every row matching the block's
  filters/search (not capped by `limit`, unlike the displayed table page).
- `sum` → requires `field`; a SQL `SUM` of `field` over every matching row.
  Non-numeric values count as 0 rather than being skipped-and-reported.
- `group-by` → requires `field`; a SQL `GROUP BY` on the stored column value
  of `field` (a reference field groups by id, not the resolved label; empty
  values bucket under `(none)`). Groups are ordered by descending value,
  ties broken by key. With the optional `sum` key each group's value is
  `SUM(field)` instead of the row count. `field`/`sum` must name a real
  read-model column of the kind (or task's `openSubtaskCount`); any other
  name silently yields 0 / no groups rather than a validation error.

Rendering: in `view: table`, `count`/`sum` rollups render as a summary row
under the table and each `group-by` renders as a compact grouped sub-table
(group → value). In chart views the **first** `group-by` rollup provides the
series: one bar/point/slice per group, value per the group-by rules above.

### Validation summary

Errors are accumulated (the card shows all problems at once), and any error
prevents query execution:

1. Body must be non-empty, well-formed YAML, and a mapping.
2. `kind` present and in the kind enum; `view` in the view enum.
3. Unknown top-level keys rejected.
4. `filters` keys in the per-kind allowlist; values scalar.
5. `sort` entries are mappings with an allowlisted `field` and
   `asc`/`desc` direction.
6. `columns` a list of non-empty strings.
7. `limit` an integer in 1–200.
8. Rollup `op` in enum; `sum`/`group-by` require `field`.
9. `view: bar|line|pie` requires at least one `group-by` rollup.

## Module layout

| Concern | Module |
|---|---|
| Schema types, parse/validate, serialize, task template, filter/sort/column allowlists, `ListQueryInput` mapping (adds `today`/`currentUserId`) | `src/domain/poutineViewBlock.ts` (pure) |
| Cell-value extraction/formatting, number text, rollup/chart result types and caps (`POUTINE_VIEW_CHART_MAX_SERIES`, "Other", `(none)`) | `src/domain/poutineViewRollups.ts` (pure; no aggregate math) |
| Rollup and group-by SQL (COUNT/SUM/GROUP BY, top groups plus "Other") | `queryAggregateRollup` in `src/services/readModel/queries.ts` |
| Query execution at the read-model boundary | `queryPoutineViewResult` in `src/app/poutineViewQuery.ts` (displayed page via `queryReadModelRows`, one `queryAggregateRollup` call per rollup, chart series from the first group-by) |
| SVG geometry for bar/line/pie (pure path/layout math) | `src/domain/chartGeometry.ts` |
| SVG chart components (theme-token colors, no animation, `.sr-only` data table) | `src/components/PoutineViewCharts.tsx` |
| Block renderer (table, charts, rollups, error card, query editor) + MDXEditor code-block descriptor | `src/components/PoutineViewBlock.tsx` |
| Field formatter: header labels, value display, group labels, footer and empty-state nouns (A5) | `viewColumnLabel`, `viewValueText`, `viewGroupLabel`, `viewCountText`, `viewEmptyText` in `src/domain/viewCellLink.ts` |

Execution context: the descriptor's editor in `PoutineViewBlock.tsx` passes
`today = localDateKey(new Date())` and the vault's `currentUserId`, and
`poutineViewSpecToListQueryInput` adds `today` for kinds whose filters accept
it (`task`, `person`, `transcript`, `paper`, `project`) and `currentUserId`
for `task` queries.

## Editor integration (MDXEditor)

Precedent: `MarkdownBodyEditor` already customizes MDXEditor's image plugin
(`imagePlugin({ ImageDialog: HiddenMdxImageUi, ... })`) and layers custom
affordances via `MarkdownAssets`. View blocks follow the same pattern using
the code-block extension point:

- `codeBlockPlugin` (already configured in `MarkdownBodyEditor.tsx`) gains
  `codeBlockEditorDescriptors: [poutineViewCodeBlockDescriptor]`. The
  descriptor matches `language === 'poutine-view'` and renders
  `PoutineViewBlock` in place of the code text. Non-matching languages keep
  their current behavior.
- The descriptor's Editor component parses the block code on every render
  (parsing is cheap and pure) and either renders the live view or the error
  card. It reads the workspace index via `useWorkspace()` and re-queries when
  the block code, the workspace index identity, or a manual refresh changes.
  A refresh button covers index updates that don't swap the index object
  (acceptable for v1 per roadmap).
- **Edit query**: a header action toggles the block into a plain
  `<textarea>` bound to the raw YAML with Cancel and Done buttons (Done
  commits to the Lexical node via `useCodeBlockEditorContext().setCode` when
  the text changed). No query-builder UI in v1. When the surrounding editor is
  not editable (report read view), the edit affordance is hidden.
- **Insert view**: a markdown toolbar command (`insert-view`, insert group)
  inserts a template `poutine-view` block for tasks (`status: notDone`,
  columns `name`/`dueDate`/`status`, sorted by due date).

The report panel read view reuses `MarkdownBodyEditor` with
`disabled={true}` (`ReportObjectPanel.tsx`), so blocks render live there with
no extra wiring — read-only rendering keeps working, only editing affordances
are suppressed.

## Error rendering

Invalid blocks render an inline card (`poutine-view-error` styling) with:

- a short heading ("Invalid view block"),
- the full list of validation messages,
- the raw YAML in a `<pre>` so no content is hidden,
- the same "Edit query" affordance so the user can fix the block in place.

Query-time errors (e.g. read model unavailable) render under the block header
as one danger-styled line (`poutine-view-query-error`, `role="alert"`) with the
query error message; the spec remains valid, so Refresh recovers the view once
the index is available.

## Charts

Hand-rolled SVG, no animation, sized to the block width via `viewBox`:

- **bar**: vertical bars, one per group; value labels above bars, group
  labels below (truncated with `title` tooltips).
- **line**: single polyline through group values in group order, with point
  markers.
- **pie**: full-circle arcs per group fraction plus a legend list
  (group, value, percentage). A single 100% slice renders as a full circle.

Geometry (bar rects, line points/path `d`, pie arc paths) is computed by pure
functions in `src/domain/chartGeometry.ts` so it is unit-testable without
DOM. Colors cycle through a dedicated categorical palette
(`--chart-1`…`--chart-8`, `src/styles/theme.css`) — not the semantic status
tokens, which repeat hues and are literally the same color for some pairs in
dark mode (finding 5) — so charts stay distinguishable and follow light/dark
themes automatically; text uses `--text`/`--text-muted`.

A group-by with more than 20 groups returns the top 19 plus one "Other" group
(sized from a second aggregate query, so the total stays exact) — since U4
this applies at the SQL query level (`queryAggregateRollup`, called with
`POUTINE_VIEW_CHART_MAX_SERIES` from `src/app/poutineViewQuery.ts`; the
"Other" group is added there), so both the
grouped sub-table and the chart series are capped the same way, and 40+
categories stay readable instead of overflowing the plot (finding 4).

Bar and line charts render a visually-hidden (`.sr-only`) `<table>` with the
same label/value pairs alongside the SVG (`ChartDataTable`,
`PoutineViewCharts.tsx`) — the SVG's `<title>` hover tooltips are otherwise
unreachable by keyboard or touch (finding 6). The pie chart's legend is
already visible text, so it doesn't need one.

## Out of scope for v1 (deferred)

- Inline editing of result rows; row click-through to objects.
- Query-builder UI; computed/formula columns beyond count/sum/group-by.
- Pagination beyond the first page; CSV export.
- Multiple series per chart; axes with tick labels; stacked bars.
- Freeform grid (Theme 8.4).
