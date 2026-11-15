# Action registry: design note

**For the maintainer's review. No code changes with this note; nothing here is built.** It answers ledger item L1938
(FIN-UI-2): "feature-registered actions replacing AppShellInner prop threading". Approve, change or reject the unit
list in "Move order" before any unit starts.

## The problem

`src/app/AppShellInner.tsx` (1357 lines) creates every app action (open a panel, close a tab, save, rename, toggle a
popover) and hands each one down as a function. It does so through dependency bags: object literals that name 7 to
37 functions each and are passed to a hook, a builder or a component.

What a one-time AST count over `AppShellInner.tsx` found (the script and its JSON are in the run folder, not in the
repo; rerun it from the unit that adds the guard):

- 17 bags with at least 6 handler-named entries (`open*`, `close*`, `set*`, `handle*`, `toggle*`, `save*`, ...).
- 300 handler entries in those bags in total. 12 of the bags are mostly `set*` state setters, 5 are mostly
  actions.
- Largest: `compositeInput` for `makeAppShellComposites` (37 entries), `buildWorkspacePanelOutletDepsFromFlat`
  (35), `useAppSettingsBoot` (21), `useAssistantChat` (20), `useResetViewState` (17), `shellAppCommandRunner` (15).
- The same function appears in many bags. `closeWorkspacePanel`, `setWorkspacePanels`, `setActiveWorkspaceTabId`
  and `setRightWorkspaceTabGroups` each appear in five or more.

Why it hurts: a new action means editing the shell, the bag type, the builder and the consumer; the shell cannot
shrink (APP-1 Known gap: "dependency bags"); a bag's order and identity decide when children re-render; and a test
for one consumer has to build a whole bag.

Setters are a different problem from actions. This note covers actions (functions that do something a person asked
for). State setters are left to the state owners (see "Not in scope").

## What exists today

- `AppAction` and `appActionForCommandId` (`src/app/appActions.ts`): a closed union of seven navigation requests
  (`open-list`, `open-object`, `new-object`, `open-utility`, `open-eval`, `open-browser`, `toggle-alerts`).
  `makeRunAppAction` (`src/app/makeRunAppAction.ts`) maps each to one of eight injected functions. The shell
  threads `runAppAction` to the command palette, the sidebar and the list panels.
- **The M1 registry** (`src/menu/menuActionRegistryModel.tsx`, built in `src/app/panelMenuRegistry.ts`; M1 is
  item 77's menu owner, C14b the registry step). `createMenuActionRegistry()` holds `id -> provider`;
  `lookup(id, target)` returns a `MenuActionBinding` or null (null hides the row). `useRegisterMenuActions`
  registers a feature's providers on mount, reads them through a ref at lookup time, and re-registers only when the
  id set changes. Surfaces draw rows from generated modules (`src/menu/*.gen.ts`, from
  `shared/poutine-rules/rules/menu-actions.yaml`). Today one feature, the workspace panel menu
  (`panelMenuActionProviders`: expand, rename, Done, raw, close), registers through it. The tab menu and the panel
  "..." menu read it instead of taking props.

What the M1 registry lacks for general actions:

1. It is menu-shaped. A binding is label-and-handler data for a row; there is no plain "run action X with args"
   call, so a keyboard shortcut, the command palette, a deep link or a test cannot use it.
2. Ids are free strings typed only by the YAML-generated surfaces. Nothing checks that an id has exactly one
   provider; a second `register` for the same id silently replaces the first.
3. Target is only `{ id }` (a panel id). Actions with an object, a vault or a selection have no typed target.
4. One provider per id, no scope. There is no way to say "this action applies to the focused panel" versus
   "to the window", and no unregister order when two features mount and unmount.
5. No ownership record: nothing says which module owns which id, so no guard can reject a new prop path.
6. It is unused outside the panel menu, so the other 290+ threaded entries have no home.

## Ownership

Principle IDs are from `docs/technical-guide.md#architecture-principles`; the rules are in AGENTS.md "App
Architecture".

- **APP-1** (shell is orchestration only). The shell creates the registry and provides it; it holds no action
  bodies. Moving bodies to feature hooks is the point; the shell's bag count falls with every unit.
- **APP-2** (panel state keyed to its panel). An action takes its panel id (or object id plus vault id) as a typed
  target and reads that panel's own state. A registered handler must never close over "the focused panel" or an
  ambient draft.
- **UI-2** (one owner per behaviour). One module owns each action id. The registry refuses a second owner for an id
  (a duplicate `register` throws in dev and in tests).
- **UI-1** (shared primitives). Menus, the palette and shortcuts consume the registry through the existing
  `ActionMenu` / menu-action surfaces. No panel builds a bespoke button wired to a prop.
- **APP-3** (platform behind boundaries). An action that needs a native or Electron call gets it from its feature
  hook, not from the registry. The registry is platform-neutral so iOS and desktop share ids.
- **READ-1** is untouched: no action here lists or searches objects; actions that need rows go through the
  read-model client as they do now.

Owner of the registry itself: src/app/actions/ (proposed, not yet there) (new), with the runtime kept in `src/menu/` only for the menu
binding shape. Proposed: the generic runtime moves to src/app/actions/actionRegistry.ts (proposed, not yet there); the menu registry
becomes a thin layer over it (unit 2).

## Proposed shape

- `ActionId`: a string literal union generated from a short YAML or TOML list, so an unknown id fails tsc.
- `ActionSpec<Id>`: `{ id, target: 'none' | 'panel' | 'object', args }`, one per id, typed.
- `registry.register(id, handler)` returns a remover and throws on a second live owner.
- `registry.run(id, target, args)` returns `Promise<ActionResult>` (`ran | not-applicable | failed(reason)`). A
  failure goes to the notify owner (UI-4), never swallowed.
- `registry.binding(id, target)`: the menu form, which keeps `MenuActionBinding` for the menu surfaces.
- `useRegisterActions(registry, handlers)`: the existing ref-based hook, so a handler always sees current state.
- Context: `ActionRegistryContext` and `useActionRegistry()`; outside a provider an empty registry, so a panel
  rendered alone in a test runs nothing and throws nothing.

## Move order

Each unit is small, independent after unit 1, and lands on its own. Every unit lists its test. A unit moves actions
for one area and deletes the matching bag entries in the same commit (no second form kept, APP-6).

1. **Registry runtime and typed ids.** Add src/app/actions/actionRegistry.ts (proposed, not yet there), the id list, `run` and the dev
   duplicate check. Test: `actionRegistry.test.ts` (register, run, remover, duplicate throws, not-applicable,
   failure notifies once). No consumer yet.
2. **Menu registry on the runtime.** `createMenuActionRegistry` becomes a view over the runtime; the panel menu
   providers move to src/app/actions/panelActions.ts (proposed, not yet there). Test: the existing `menuActionRegistry.test.tsx`,
   `menuActionRegistryModel.test.tsx`, `PanelMoreMenu.test.tsx` and `WorkspaceTabs.test.tsx` pass unchanged.
3. **Navigation actions.** `AppAction` and `makeRunAppAction` register as `nav.*` ids; the palette, sidebar and
   `appCommandRunner` call `registry.run`. Test: `appActions.test.ts`, `appCommandRunner.test.ts`, plus a case that
   the palette and a menu row reach the same handler.
4. **Panel lifecycle actions** (close, replace, focus, expand). Registered by the lifecycle owner
   (`makeCloseWorkspacePanels`, UI-2). `closeWorkspacePanel` leaves five bags. Test: the close-owner tests in
   `panelLifecycle` and a two-panel case showing close acts on the named panel only (APP-2).
5. **Object actions** (open, delete with undo, rename, status). Registered by their existing owners
   (`objectDeleteAction` and friends). Test: the delete and undo tests plus a vault-keyed target case.
   Done (AR-5): `object.open`, `object.delete`, `object.delete-now`, `object.undo-delete` and `object.task-done` (task done)
   are registered by `registerObjectActions` (`src/app/actions/objectActions.ts`). Not moved: rename (a panel title focus,
   already `panel`-level).
   Done (AR-5b): every opener (panel links, list rows, search results, chat references, app commands, mounted vaults) runs
   `object.open` through `openObjectAction(navActions, request, mode)`; the args carry `mode`, `highlightLine` and the
   `referenceKind` of a day or chat. `openObjectReference` left the Navigation context, the chrome props and every dep bag
   (APP-6); the one handler is the owner's `openObjectHandler`. A request with no `vaultId` opens in the window's own vault.
6. **Chat and assistant actions** (`openChatPanelInNewGroup`, clip menu). Test: the chat panel tests.
7. **Settings, sync and vault actions** (`openVaultPath`, recovery, mounted vaults). Test: multi-vault guardrails.
   Done (AR-7): `vault.choose`, `vault.open-path`, `vault.reload`, `vault.reindex` and `vault.give-primary-identity` are registered by
   `registerVaultActions` (`src/app/actions/vaultActions.ts`); `settings.refresh-ollama` and `settings.reload-official-extractor` by
   `registerSettingsActions` (`settingsActions.ts`). The app commands, the mounted-vault controller, the vault creation, the sidebar and
   phone menu rebuild rows, the welcome and settings panels and the history restore run them through the registry; a refused switch comes
   back as a value (STORE-4). Not moved: `setRecoveryMessage` (a notice setter, FU-NOTICE-CHANNEL-DESIGN).
8. **The guard** (below), landed with the last unit that empties the bags, or earlier with a ratchet.
   Done (AR-8): `src/tests/actionThreadingGuard.test.ts` pins the bag entries (hard caps) from `scripts/dev/shell-bag-count.mjs`; the id-versus-prop rule (part 2) is not built.

Order rationale: units 1 to 3 give the palette, shortcuts and menus one path before any bag shrinks; 4 comes
before 5 to 7 because the close action is the most repeated entry.

## Risks

- **Stale closures.** A handler registered once that closes over old state acts on old data. Mitigation: the M1
  pattern, providers read through a ref at call time (`useRegisterMenuActions`). Keep it. Each unit adds a test
  that changes state, then runs the action, and checks it sees the new state.
- **Panel-keyed state (APP-2).** The danger is a handler that uses "the active panel". Targets are explicit; the
  test for each unit opens two panels and runs the action on the second.
- **Ordering.** A layout effect registers before children read it. Registering in an effect that runs after a
  child's first lookup shows a hidden menu row for a frame. Mitigation: register in `useLayoutEffect` (as today)
  and have `run` return `not-applicable`, never throw, for an id not yet registered.
- **Unmount races.** Two features registering one id as one unmounts. The remover checks the provider it removes
  (as today); duplicates are refused, so this only matters during remount, which the test covers.
- **Re-render cost.** A bag changed identity each render and re-rendered children; a context value that is stable
  fixes that. Verify with one render-count test on the busiest consumer (`WorkspaceTabs`).
- **Error paths.** Today an unhandled rejection from a prop handler is the caller's. `run` must catch once and
  notify (UI-4); a unit that forgets this loses error text.
- **Hidden coupling by string id.** Mitigated by the generated `ActionId` union and the unused-id check in the
  guard.
- **Big diff.** A unit that moves too much is split; units 5 to 7 can each be halved.

## The guard

A test (src/tests/actionThreadingGuard.test.ts (proposed, not yet there), listed in the APP-1 "Enforced by" line) with two parts:

1. A ratchet `shell-action-bag-entries`: the count of handler-named entries in `AppShellInner.tsx` object literals
   with six or more of them (the count in this note's script, moved into `scripts/dev/` with a test and a planted
   violation). It starts at the current number and each unit lowers it; the principle ratchet file records it like
   `app-tsx-lines`. At zero action entries (setters excluded by name) the ratchet turns into a hard fail.
2. A rule that a name registered as an action id cannot also appear as a prop or bag key outside the registry
   consumers (tsrefs-based: the id's handler symbol has one declaration and no re-export through a deps type).
   Built as `scripts/dev/action-handler-leaks.mjs` (AST): it maps each key of an object literal passed to a
   `register*Actions(...)` call in `AppShellInner.tsx` to the handler symbol (`x`, `comp.x`, or the callee of a
   one-call arrow), and flags that symbol as a JSX prop value or object key value anywhere in `src/`. A hard fail (zero leaks, no pin; it
   landed as a ratchet at 71 by text, 12 by identity). It resolves symbol identity with the TypeScript checker over
   `tsconfig.app.json`, so a same-named local elsewhere is not flagged.
   Decision for part 2: a callback built by the registry's own adapter, `shellCallbacks(actions)`, may be passed as a
   prop or context field, because it runs ids. Kind hooks may keep reading those ports from `ShellHookContext`. What the
   guard forbids is passing the raw handler a `register*` call registers.
   The bag counter (part 1) also counts the handler-named keys of a spread local object literal (`...releaseClosing`).

Prove it with `node scripts/mutation-check.mjs src/app/AppShellInner.tsx --search ... --replace ...` adding one
handler entry to a bag, expecting the guard test to fail.

Known gaps: the `ALLOWED` names in `scripts/dev/shell-bag-count.mjs` stay as bag entries, each with its reason there:
notice sinks, port factories and port objects, the persistence owner functions, owner input callbacks, late-bound
refs, value refs and `openNamedObjectDraft`. None is an app action.

## Not in scope

- State setters (`setWorkspacePanels` and the 12 mostly-setter bags). Their fix is state owners and contexts, a
  separate design (APP-1, APP-2).
- Changing which actions exist, their labels or shortcuts (the YAML registry keeps those).
- Windows or Android paths. Ids are platform-neutral.

## Open questions for the maintainer

1. Is src/app/actions/ (proposed, not yet there) the right home, or should the runtime stay in `src/menu/`?
2. Should `run` be allowed to return a value, or is fire-and-forget (as every prop handler is) enough?
3. Is the guard allowed to start as a ratchet, or must it be a hard fail from unit 1?
