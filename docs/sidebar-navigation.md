# Left Sidebar Navigation

The left sidebar is data-driven. Kind list rows come from each kind descriptor's `[navigation]` table (`docs/creating-kinds.md`). Calendar, search, the utility rows and the context menus come from `shared/poutine-rules/rules/navigation-registry.yaml`. `src/domain/poutineRules.ts` parses that YAML and merges the kind rows in front of the YAML `objects`. Their keyboard shortcuts (⌃⌘1–9 for the sections, the New keys) are in the shortcuts registry, `shared/poutine-rules/rules/menu-actions.yaml`.

## Source of truth

- Kind list rows: `[navigation]` on `kinds/<kind>.kind.toml` (`showInSidebar`, `sidebarOrder`, and the command orders). Keep `sidebarOrder` below 80 so the entry sorts before Calendar.
- `shared/poutine-rules/rules/navigation-registry.yaml`:
  - `objects` — the lists that are not kinds (Calendar, Search)
  - `utilities` — sidebar utility rows (Settings, History, Jobs, and the rest; eval views such as Pairs use `action: eval.*`)
  - `sidebarContextMenu` — right-click menu rules for list items and placement

## Object entries

A kind does not get a copy of its row in the YAML. The merge is `kindRecordNavigation` and `kindNavigation()` inside `poutineRules.ts`.

## Utility entries

```yaml
utilities:
  settings:
    display:
      label: Settings
      icon: settings
    navigation:
      showInSidebar: true
      sidebarOrder: 100
      action: utility.settings
      view: settings
      advancedOnly: false

  schema:
    display:
      label: Schema
      icon: table-properties
    navigation:
      showInSidebar: true
      sidebarOrder: 350
      action: utility.schema
      view: schema
      advancedOnly: true
```

`view` maps to `UtilityPanelType | TaskEvalViewerTab`. `advancedOnly: true` hides the item unless the user has enabled advanced mode. An optional `countKey` (`activeBackgroundJobCount`, `dueFlashcardCount`) appends a live count to the label. Settings is excluded from the utility rows and rendered on its own in the sidebar's secondary nav; the LAN sync row also needs the `lanSync` platform capability.

## Sidebar context menus

Each list has three entries in the YAML, one per mode (`new-group`, `same-group`, `rightmost-group`); one is shown here.

```yaml
sidebarContextMenu:
  objectList:
    unopened:          # list not open yet
      - id: openInNewGroup
        label: Open in new group
        mode: new-group
        enableWhen: "platform.supportsMultiplePanelGroups"
        handler: navigation.openListInNewGroup
      # openInFocusedGroup (same-group), openInRightmostGroup (rightmost-group)
    opened:            # list already open
      - id: focusOpenTab
        label: Focus open tab
        enableWhen: "true"
        handler: navigation.focusOpenTab
      # openNewInstanceInNewGroup / …InFocusedGroup / …InRightmostGroup
  placement:
    - id: openInNewGroup
      label: Open in new group
      mode: new-group
      enableWhen: "platform.supportsMultiplePanelGroups"
      handler: navigation.openInNewGroup
    # openInFocusedGroup, openInRightmostGroup
```

`enableWhen` is evaluated by `sidebarRegistry.tsx` against `getGeneratedPlatformCapabilities(platform)`.

## Build pipeline

`scripts/poutine-rules.mjs` reads the YAML and is used by two scripts:

- `scripts/validate-rules.mjs` (`npm run rules:validate`) — validates the rule package (CEL subset, action references, navigation registry, schema metadata)
- `scripts/generate-rules.mjs` — regenerates checked-in generated rule artifacts (`npm run rules:generate`):
  - `docs/navigation-registry.generated.md` — the documentation table
  - `src/domain/quickCaptureRules.generated.ts` — desktop/runtime quick capture metadata
  - `ios/PoutineMobileCore/Sources/PoutineCapture/QuickCaptureRules.generated.swift` — native quick capture metadata
  - `swift/PoutineRegistry/Sources/PoutineRegistry/KindRegistry.generated.swift` — every kind's vault directory and id start (written by `config:generate` from the kind files, not from this registry; `VaultObjectDirectories` in PoutineSyncCore reads it)

TypeScript rule data is loaded at runtime by `src/domain/poutineRules.ts`, which imports the YAML files as raw strings and parses them with `js-yaml`. Navigation rows are not generated into TypeScript. Quick capture metadata is the generated TypeScript and Swift listed above.

`npm run rules:check` validates the rules and verifies all checked-in generated rule artifacts are up to date without rewriting them. `npm test` runs this check (through `npm run generated:check`) before Vitest.

## Runtime API

`src/app/sidebarRegistry.tsx` reads that runtime registry:

```ts
sidebarPrimaryItems()          // object list items, sorted by sidebarOrder
sidebarUtilityRows(options)    // utility items grouped in pairs, filtered by advancedMode
sidebarSettingsItem()          // the settings item (rendered apart from the utility rows)
sidebarListMenuOptions(...)    // right-click options for a list item
sidebarPlacementMenuOptions()  // right-click options for placement in groups
sidebarActionTarget(actionId)  // routes an action ID to navigate/utility/eval
sidebarCreateActionForSection(section)  // the "new" button for a section
```

`persistableWorkspaceListSections()` and `persistableUtilityPanelTypes()` in `src/app/appState.ts` are also derived from the registry, so persisted tab state stays in sync automatically when sections are added or removed.

## What the registry drives

Those two sources, merged as above, control all of these without a hand-written list:

- Left sidebar item list
- Sidebar item order
- Command palette entries and their order
- "New" button presence per section
- Right-click / context menu options
- Persisted panel type allowlists
- Advanced-mode gating per item
- iPhone navigation drawer items (`mobileNavigationItems()` in `src/app/mobileNavigationRegistry.ts`, read in the web layer)
