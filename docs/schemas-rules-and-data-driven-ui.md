# Schemas, Rules, and Data-Driven UI

## Architecture

The app has a shared rules layer in `shared/poutine-rules/` consumed at runtime. CEL is used only for predicates; transforms stay declarative. Rule data is loaded at runtime by `src/domain/poutineRules.ts`, which imports the YAML files as raw strings and parses them with `js-yaml`. `npm test` runs `npm run generated:check` (which runs `npm run rules:check`) before Vitest, so rule validation and checked-in generated artifact drift are both caught during the normal test path.

**Design constraint: CEL answers yes/no; native code performs the action.**

```
TS object schemas → data shape, field types, id prefixes, storage config (src/domain/objectSchemas.ts)
JSON Schema       → checked copy of the same shape for tooling and native generators
YAML rules        → filters, transforms, actions, preview, platform, navigation
Runtime module    → parses YAML → exports typed functions (src/domain/poutineRules.ts)
App adapters      → thin wrappers mapping app types to the runtime functions
App UI            → calls adapters; never reads YAML directly
```

**Schema authority.** Each kind's descriptor, `kinds/<kind>.kind.toml`, is the source of truth: `npm run config:generate` turns the descriptors into `kinds/kinds.generated.json` and `src/domain/kindTypes.generated.ts` (see `docs/creating-kinds.md`). At runtime the object schemas come from `src/domain/objectSchemas.ts`; `poutineRules.ts` re-exports that object as `generatedObjectSchemas`. The rules scripts read each kind's schema from `kinds/kinds.generated.json`: `rules:check` validates its metadata (kind, table name, vault directory, file extension, display field, complete field metadata), and the generators read its `vaultDirectory` for the restore contract and its `fields` for the merge policy. There are no JSON schema files.

**Kinds.** All 15 object kinds have a descriptor in `kinds/*.kind.toml`. `npm run config:check` fails when the generated files drift from those descriptors. A kind's code, when it needs any, is the modules named in its `[code]` table. `study`, `team`, `learnday` and `learnpack` were added by `npm run kind:new`. Merge strategies are the kind TOML (field `merge`) and settings/*.settings.toml (a vault file). `objectSchemas`, `normalObjectStorageConfigs` and the read-model configs are views over `kinds/kinds.generated.json` (`src/domain/kindData.ts`).

## Shared rules package

```
shared/poutine-rules/
  (object schemas: kinds/<kind>.kind.toml, no files here)
  rules/
    navigation-registry.yaml   → sidebar, command palette, keyboard shortcuts
    task-list.yaml             → task filter predicates and sort fields
    object-actions.yaml        → shared action definitions (per-object action lists, related panel sections, list preview pills and navigation entries are in each kind's TOML: `[actions]`, `[panel]`, `[[preview]]`, `[navigation]`)
    platform-capabilities.yaml → per-platform feature flags
    quick-capture.yaml         → default object kind, modes and triggers for a quick capture (Q1); each kind's `[capture]` is in its kind file
  fixtures/
    task-list.json             → task filter test cases (shared with Swift)
    task-save-transforms.json  → save transform test cases (shared with Swift)
```

A vault file's merge rules are settings/*.settings.toml; object rules are `merge` on each kind-file field (docs/conflict-convergence-design.md).

## Runtime module

`src/domain/poutineRules.ts` is the runtime rule module. It imports the YAML files as raw strings using Vite's `?raw` suffix and parses them with `js-yaml` at module load time. CEL expression strings are compiled to JS functions once at load time.

`scripts/generate-rules.mjs` (entry point) + `scripts/poutine-rules.mjs` (implementation) produce the checked-in generated rule artifacts:

```
docs/navigation-registry.generated.md                  — documentation table
src/domain/quickCaptureRules.generated.ts              — desktop/runtime quick capture rule metadata
ios/PoutineMobileCore/Sources/PoutineCapture/QuickCaptureRules.generated.swift — native quick capture rule metadata
swift/PoutineRegistry/Sources/PoutineRegistry/KindRegistry.generated.swift (by config:generate) — the kind facts Swift reads; VaultObjectDirectories.swift in PoutineSyncCore is a hand-written facade over it — every kind's vault directory (public, for every Swift package, capture included: iOS full reindexes, the sync merge's kind lookup)
src/domain/mergePolicy.generated.ts                       — the kind TOML (field `merge`) and settings/*.settings.toml (a vault file), resolved per kind and per file, for the one merge engine (Swift runs it through JavaScriptCore: `npm run merge-bundle:generate` writes swift/PoutineGitCore/Sources/PoutineGitCore/PoutineMergeBundle.generated.swift, `merge-bundle:check` is in generated:check)
```

Artifact policy:

- Checked in: rule source files, fixtures, generator scripts, and the generated rule outputs listed above.
- Ignored: dependency folders, build products, simulator builds, DerivedData, temporary app bundles, package outputs, caches, test output, local vault/runtime state, and SQLite indexes.
- Regenerated-on-check: `npm run rules:check` validates rules and compares every checked-in generated rule artifact without rewriting files; `npm run rules:generate` rewrites them intentionally.

The runtime module exports:

| Export | Source | Used by |
|--------|--------|---------|
| `generatedObjectSchemas` | `src/domain/objectSchemas.ts` (re-export) | `objectPanelDefinitions.ts`, `schemaPanelModels.ts`, `ObjectPanelRenderer.tsx` |
| `generatedRuleDefinitions` | all YAML rules | `objectPanelDefinitions.ts`, `ruleAdapters.ts`, `taskListView.ts` |
| `generatedSidebarItems` | navigation-registry.yaml | `sidebarRegistry.tsx`, `mobileNavigationRegistry.ts`, `appState.ts`, `appActions.ts`, `commandPaletteSearch.ts` |
| `generatedSidebarContextMenuRules` | navigation-registry.yaml | `sidebarRegistry.tsx` |
| `generatedTaskMatchesListFilters` | task-list.yaml | tests only (`listSql.test.ts` compares it with the list SQL) |
| `taskListRules` (`src/domain/taskListRules.ts`) | task-list.yaml | the read-model task list SQL (`listSqlExtensions.ts`) |
| `applyGeneratedSaveTransforms` | `[[saveTransforms]]` in `kinds/task.kind.toml` | `ruleAdapters.ts` |
| `generatedObjectActionState` | object-actions.yaml | `ruleAdapters.ts` |
| `generatedPreviewItems` | the kinds' `[[preview]]` | `ruleAdapters.ts` |
| `generatedPlatformCapabilities` | platform-capabilities.yaml | `ruleAdapters.ts` (→ `sidebarRegistry.tsx`) |

App code calls the runtime functions through `src/domain/ruleAdapters.ts`, which maps app-typed records to the runtime functions' less strict `Record<string, unknown>` signatures.

## Rule file shapes

### Task list filters (`task-list.yaml`)

```yaml
taskList:
  filters:
    status:
      all: "true"
      notDone: "task.status == 'new' || task.status == 'open'"
      new: "task.status == 'new'"
      open: "task.status == 'open'"
      done: "task.status == 'done'"
    priority:
      all: "true"
      urgent: "task.urgent == true"
    due:
      all: "true"
      overdue: "has(task.dueDate) && task.dueDate < today && (task.status == 'new' || task.status == 'open')"
      today: "task.dueDate == today"
      upcoming: "has(task.dueDate) && task.dueDate >= today"
      none: "!has(task.dueDate)"
    mode:
      list: "true"
      project: "true"
      today: "(task.status == 'new' || task.status == 'open') && has(task.dueDate) && task.dueDate <= today"
      next: "(task.status == 'new' || task.status == 'open') && (!has(task.dueDate) || task.dueDate > today)"
      waiting: "(task.status == 'new' || task.status == 'open') && size(task.assignees) == 0 && size(task.assigneeTeams) == 0"
  sort:
    pinnedFirst: "task.pinned == true"
    urgentFirst: "task.urgent == true"
    fields:
      updated: "task.updatedAt"
      due: "task.dueDate"
      title: "task.name"
```

The same rules drive both evaluators. `generatedTaskMatchesListFilters` evaluates status, priority and due in memory; the read-model task list compiles every group (including `mode`) to SQL (`compileRuleSql` in `src/services/readModel/ruleSql.ts`): `task.<field>` is the owner-table column, `has()` is "not NULL and not empty", `size()` of a join field counts its join-table rows, and `today` is bound as a parameter. `status.notDone` is also the "open task" predicate every open-task count and filter uses (`activeTaskStatusSql`). The rules are loaded once by `src/domain/taskListRules.ts`.

`generatedTaskMatchesListFilters` (`src/domain/poutineRules.ts`) is exercised by `poutineRules.test.ts` and the shared Swift fixtures; no app code calls it, since the task list panels query SQLite. A change to a predicate here changes what the task list shows: `src/services/readModel/listSql.test.ts` checks that the SQL keeps the same tasks as the in-memory evaluator for every status/priority/due combination.

### Save transforms (`[[saveTransforms]]` in the kind file)

```toml
[[saveTransforms]]
id = "setCompletedAtWhenDone"
when = "record.status == 'done' && record.completedAt == ''"
set = { completedAt = "$today" }

[[saveTransforms]]
id = "clearCompletedAtWhenNotDone"
when = "record.status != 'done'"
clear = ["completedAt"]

[[saveTransforms]]
id = "assignCurrentUserWhenInProgress"
when = "record.status == 'open' && size(record.assignees) == 0 && size(record.assigneeTeams) == 0 && currentUserId != ''"
appendUnique = { assignees = "$currentUserId" }
```

Wired into `appHelpers.tsx`: `taskStatusDraftPatch` and the task save (`kindSave.ts`) call `applyObjectSaveTransforms` from `ruleAdapters.ts`. Only `task` has save transforms.

The validator accepts only the operations the runtime (`applyGeneratedSaveTransforms`) applies: `id`, `when`, `set`, `clear` and `appendUnique`.

### Object actions (`object-actions.yaml`)

Global action definitions (excerpt):

```yaml
actions:
  pin:
    label: Pin
    icon: pin
    # Pin is always available: never hidden, never disabled.
    showWhen: "true"
    enableWhen: "true"
  delete:
    label: Delete
    icon: trash
    role: destructive
    showWhen: "record.id != ''"
    enableWhen: "canDelete == true"
```

Per-object action lists (excerpt):

```yaml
objects:
  task:
    actionBar: [pin, archive, id, undoField, snoozeTomorrow, history, chat, clone, raw, delete]
    contextMenu: [open, pin, archive, snoozeTomorrow, chat, delete]
  note:
    actionBar: [pin, archive, id, undoField, history, chat, clone, raw, delete]
    contextMenu: [open, pin, archive, chat, delete]
```

`actionBar` is fully data-driven: `ObjectDetailPanel.tsx` renders `getGeneratedObjectActions(kind, …)` in list order. An id without a built-in case is a kind command (report's `copyToNote`): its label, icon and `enableWhen` come from `actions.<id>`, and the panel supplies the handler and its availability as `commands.<id>` on `ObjectHeaderActionsOptions`, which the rules read as `capabilities.<id>`; it renders only when the panel passes a handler. `contextMenu` is read only partly: `objectContextMenuItems` in `src/components/objectContextMenuModel.ts` calls `getGeneratedContextMenuActions` to look up labels and show/enable state, but the menu's items and their order are hard-coded there (Pin is always shown; open-placement, Done and Merge items are added in code; chat-linked rows use their own fixed menus). An id missing from `contextMenu` hides or disables that item; a new id in the list does nothing until the model handles it.

### Preview metadata (each kind's `[[preview]]`)

```yaml
preview:
  task:
    items:
      - id: pinned
        when: "record.pinned == true"
      - id: status
        when: "record.status != ''"
      - id: dueDate
        when: "record.status != ''"
      - id: updatedAt
        when: "has(record.updatedAt)"
      - id: urgent
        when: "record.urgent == true"
      - id: assignees
        when: "size(record.assignees) > 0"
      - id: project
        when: "record.projectId != ''"
```

Dock lists evaluate each rendered kind's `when` (`previewItemAllowed` in `src/app/listMetaBuilders.tsx`). Routine, report, card, study, team, learnday and learnpack still have no pill renderer, so their entries are not shown. `buildTaskPreviewModel` (`src/domain/objectPreviewModel.ts`) still calls `getGeneratedPreviewItems('task', …)`.

### Platform capabilities (`platform-capabilities.yaml`)

```yaml
platforms:
  mac:
    supportsMultiplePanelGroups: true
    canEditPaperInk: false
  iphone:
    supportsMultiplePanelGroups: false
    canEditPaperInk: false
  ipad:
    supportsMultiplePanelGroups: true
    canEditPaperInk: true
```

Wired into `sidebarRegistry.tsx` (sidebar placement menu `enableWhen` evaluation) via `getGeneratedPlatformCapabilities`. Host feature capabilities used by UI gates are a separate, code-owned list (`platformCapabilities()` in `src/app/platformPolicy.ts`).

## CEL expression subset

The validator rejects expressions outside this set:

```
== != < <= > >=
&& || !
has(x)
size(x)
field access
string literals
booleans
null
```

No loops. No function calls except `has` and `size`. No mutation.

## Object panel definitions

`src/domain/objectPanelDefinitions.ts` derives object UI records from generated schemas, navigation metadata, object actions, preview metadata, platform rules, and related-section rules. `objectUiDefinition(kind)` is the preferred API; `objectPanelDefinition(kind)` remains as a compatibility alias for older callers that only need the panel-shaped subset.

```ts
type ObjectUiDefinition = {
  kind: ObjectKind
  title: string
  displayField: string
  fields: ObjectPanelFieldDefinition[]
  panel: {
    bodyRole: 'form' | 'list' | 'tool' | 'chat' | 'scroll'
    relatedSections: ObjectPanelSectionDefinition[]
  }
  actionIds: string[]
  preview: PreviewMetadataDefinition[]
}
```

`src/components/ObjectPanelRenderer.tsx` and `ObjectDetailPanel` are the shared shell for object detail panels. Panel model modules prepare draft state, validation, related-section models, and field overrides; the renderer consumes the object UI definition for panel role, metadata, action ids, related-section order, and schema-derived fields.

Panel code should not restate action order, object labels, related section lists, preview metadata, or panel body roles. Add missing shared behavior to the schema/rules/object UI definition layer first.

## Object list config

`src/domain/objectListConfig.ts` owns the list model for every object kind. It defines list defaults, filters, sort options, search behavior, relationship-count requests, reference-count requests, preview metadata routing, and main-vs-related list scope.

Renderer adapters consume this config through:

- `src/app/readModelListRows.ts` for common read-model list execution and object record conversion.
- `src/app/objectReadModelListBundles.ts` and `src/app/useReadModelListBundle.ts` for bundled multi-kind list queries.
- `src/app/listMetaBuilders.tsx`, `listMetaItemRenderers.tsx`, `listReferenceResolvers.ts`, `listReferenceCounts.ts`, and `listRelationshipCounts.ts` for preview metadata and counts.
- `src/components/ListFilterControls.tsx` and `src/components/useListFilters.ts` for filter UI and state.

Main lists, related lists, search rows, reference pickers, preview rows, and row metadata should ask these config/adapters for behavior instead of hard-coding per-kind branches.

## What is data-driven now vs what is not

**Driven from shared definitions** (rules YAML, `objectSchemas.ts`, `objectListConfig.ts`, read-model config) **instead of per-panel code:**

- Sidebar navigation (see `docs/sidebar-navigation.md`)
- Task save transforms (completedAt, assignee auto-fill)
- Object action definitions and per-object action bars; context menu labels and show/enable state
- Task preview metadata field inclusion
- Sidebar placement menu platform flags
- Object field metadata (type, label, control hint, references, order)
- Related section lists per object panel
- Object kind display titles, people-field routing, related-section ownership, and panel component ownership
- Object list filters, sort options, preview rows, metadata renderers, reference-count requests, and relationship-count requests
- Read-model schema/list/FTS/sort participation through `src/services/readModel/config.ts`
- Object panel body roles, action IDs, and related-section order through `objectUiDefinition(kind)`

**Still intentionally custom per surface:**

- `note` body editing uses `MarkdownBodyEditor` and asset/object-link behavior instead of a generic text field.
- `transcript` editing includes live recorder and extraction controls.
- `page` panels use digital paper/page-row behavior, not a standard edit form.
- Chats, Calendar, Settings, Evals, SQL, Schema, Jobs, Sync, History, Model Manager, and other utility panels are workflow surfaces rather than object schema forms.
- Custom panel model modules may assemble draft/reference behavior, but they should consume shared field, action, list, preview, and related-section primitives.

## Known gaps

- Dock meta for routine, report, card, study, team, learnday and learnpack does not render `[[preview]]` pills.
- Save transforms: only `task` has any.
- A kind that needs code beyond the descriptor names those modules in `[code]` (record types, editor state, orchestrators, list filters, dock rows, titles, a custom panel). The descriptors own their schema, read-model config and rules.

## Data-driven renderer API

`ObjectPanelRenderer` operates in data-driven mode when `draft` and `onChange` are provided and `fields` is omitted.

```tsx
<ObjectPanelRenderer
  definition={objectPanelDefinition('task')}
  record={task}
  draft={{ status: taskDraft.status, dueDate: taskDraft.dueDate, completedAt: taskDraft.completedAt }}
  errors={{ status: fieldError('status') }}
  disabled={!workspaceReady}
  saveError={saveError}
  skipFields={['name', 'urgent']}                            // exclude fields rendered manually
  preFields={<SchemaFieldInput field={nameField} ... />}     // rendered before auto-fields inside FieldWrapRow
  extraFields={<>...urgent checkbox + reference inputs...</>} // rendered after auto-fields inside FieldWrapRow
  relatedSections={<>...related lists...</>}                 // rendered after divider
  displayLabels={{ firstName: 'First', lastName: 'Last' }}  // overrides field.label for placeholder + aria-label
  onChange={(key, value) => { ... }}
/>
```

The renderer auto-renders all non-system, non-reference fields from `generatedObjectSchemas[kind]` (that is, `objectSchemas.ts`), sorted by `ui.order`. System fields (`id`, `createdAt`, `updatedAt`, `pinned`, `sequence`, `sourceChatMessageId`, `sourcePaperRowId`, `system`), `archived`, and reference controls (`reference`, `reference-list`, `tag-list`) are skipped automatically. `readOnlyFields` renders listed fields disabled. `skipFields` and `extraFields` are props of `ObjectPanelRenderer` (fields this panel draws itself, and nodes drawn after the automatic fields), not generator insertion points.

Field render order inside `FieldWrapRow`: `preFields` → auto-rendered inputs → `extraFields`.

Textarea expand/collapse state is managed internally by the renderer (no caller wiring needed).

## Read-model config

`src/services/readModel/config.ts` is the read-model schema participation layer. Each object kind's config block is rendered from its descriptor (`kinds/<kind>.kind.toml`: field `filterable`/`sortable`/`searchable`/`storage`/`join`/`row` options and the `[readModel]` table); only `chat` is written by hand. Each kind config declares:

- owner-table fields and metadata defaults,
- list-selected columns,
- filterable and sortable fields,
- FTS columns,
- excluded fields represented by join tables or loaded only from the source object,
- explicit index overrides,
- related-preview join rows.

`schema.ts` derives owner tables, join tables, FTS/fallback tables, indexes, list columns, sortable columns, and schema versions from that config. `indexer.ts` upserts/deletes parsed vault object rows and validates configured rows. The list SQL has one config-driven builder, `listSql.ts`: every kind's list query and list row come from its read-model config, plus the bespoke filters and per-row fields that config can't express, declared per kind in `listSqlExtensions.ts`; `ruleSql.ts` compiles rule expressions (the `task-list.yaml` filters) to SQL predicates. `queries.ts` is the entry point: list queries, global search, filter options, fallback LIKE behavior when FTS is unavailable, pagination, sorting, and read-model unavailable errors. `listQueryParity.test.ts` pins every kind's list rows, order, counts and filters to a snapshot recorded from the per-kind SQL builders it replaced.

The read model is always derived state. UI write paths must save vault files first and then let scoped indexing update SQLite.
