# Quick add for tasks and notes

Built. The field is `src/components/QuickAddField.tsx`, the token parser is `parseQuickAdd` in `src/domain/quickAddTokens.ts`, and Quick Entry is `src/components/QuickEntryDialog.tsx`. The sections below are the design that landed.

Decided:

- The characters follow TickTick: `@` picks a person, `^` picks a project, `#` adds a tag, `*`
  opens the date picker and `!` marks the task urgent. Dates are also read from ordinary words.
- Tasks and notes get a tags field, so `#` has somewhere to save to.
- The work connects code that already exists rather than writing new machinery.

The answers marked "Proposed" are for the owner to confirm. They are listed at the end.

## What exists today

### One parser

`parseQuickAdd` in `src/domain/quickAddTokens.ts` is the token parser. Promote, Quick Entry, the add rows and the native capture bundle all read through it. It is span-based: a date or urgency word is a whole token, so a date inside a URL or an email stays. It reads ISO dates, `📅 date`, today, tomorrow, weekday names, short weekdays, "next/this <weekday>", "Nov 3", "3rd of November" and "Oct 30, 2026". `@mentions` resolve once at save. A unique match is assigned and cut from the title. No match, or several, stays in the title. `@me` is the vault's current user. `#tags` move into the task or note `tags` field.

### The surfaces

- **"Add task…" row.** `src/components/AddTaskRow.tsx` (47 lines) is drawn by
  `useDockList.renderDockList` when the list passes `addTask`. Enter calls `createInlineTask(title,
  scope)`, which `AppShellInner` turns into `inlineTaskRecord` and then `createWorkspaceTask`. A
  failed save puts the title back.
- **Where the add row appears.** Two places:
  - Task lists and board columns, through `inlineTaskScopeFromList`. A list filtered to a project,
    an assignee, "today" or urgent passes that value on.
  - Related task sections, through `inlineTaskAddScope`.
- **What the row's scope can set.** `InlineTaskScope` holds the fields a typed token would fill:
  `projectId`, `assignees`, `dueDate`, `urgent`, `status` and `parentTaskId`.
- **Quick Entry.** This is a dialog (`QuickEntryDialog`, a `CenteredPopup`) in the main window,
  not a separate window. It opens from:
  - Cmd-Shift-Space, prefilled with the clipboard.
  - Send to Inbox (Cmd-Option-Shift-Space), with the selection in another app.
  - The macOS Share menu.

  It has Note, Task and Tasks (one per line) kinds, a project field (`ObjectReferenceField` over
  `projectSearch`) and, with two vaults mounted, a destination vault. A save to another vault
  goes to that vault's Inbox, because projects belong to one vault.
- **iOS native capture** (the Action button, Control Center, the widget, Watch, the share sheet:
  `ios/PoutineMobileCore/Sources/PoutineCapture`). It saves a task named with the first sentence
  (`CaptureTitle.firstSentence`) and reads no tokens. "Call Maria tomorrow" saves as typed, with
  no due date.

### The pieces to reuse

- **Picker.** `useObjectPickerSearch(search, query, size)` runs the debounced, bounded read-model
  search. `useComboboxKeys` owns the highlight, Enter and Tab, Esc, and the stale-result guard.
  `ReferenceResultList` / `ResultList` inside `AnchoredPopover` draw the rows on desktop. iPhone
  and iPad use `DynamicPickerInput`'s bottom sheet. The result sizes are named in
  `objectPickerSizes`.
- **Searches.** `createObjectLinkSearch(index, { kinds: ['person'] })` searches people, and
  `{ kinds: ['project'] }` searches projects.
- **Creating a person.** The picker's create row (`menuAction`) in `PeopleArrayField` opens a
  new-person draft panel and waits for it to be saved. That suits a form but would interrupt
  quick typing.
- **Dictation.** `useTranscription().dictationButton(id, label, apply)` draws
  `FieldDictationControl`. It only appears when the platform can capture speech and field
  dictation buttons are on. Choosing a project or person from dictated text goes through
  `chooseReferenceDraftValue`.
- **Tags.** The kind descriptors have a `tags` field type (a string array). Notes use it only for
  `mergedIds`. Cards keep Anki tags as one space-separated string, indexed for list and full-text
  search. No read-model query lists the distinct tags in use.
- **No project lookup by name.** Nothing looks a project up by name (technical-guide, KIND-3; the
  guard is `noBroadScanGuards.test.ts`). A typed `^garden` is only a search until you pick a
  project. People are different: Promote already has a sanctioned moment to resolve a typed name,
  through the reader.

## Shared cases

Promote and Quick Entry read the same parser. The cases live in `shared/poutine-rules/fixtures/quick-add-tokens.json`.

## Progress

- Unit 1 (one parser) is built: `quickAddTokens.ts`, the yaml patterns, the shared fixture table
  `shared/poutine-rules/fixtures/quick-add-tokens.json`, and Promote and Quick Entry reading through
  it. Quick Entry's ✕ keeps a chip's words, and `@` resolves at save. The `^` and `#` tokens are
  parsed and listed but not stored yet (units 2 and 4).
- Unit 2, first step: the "Add task…" row is a quick-add field (`useQuickAddField`). It has the `@`
  and `^` popups, picks stored by id, date and urgency chips, Backspace and ✕ behaviour, IME
  handling, unpicked `@` resolved at save, and the "not shown in this list" notice. Chips sit
  under the field rather than inside it.
- Unit 2, second step: Quick Entry's first line uses the same hook. `@` adds a person chip (saved as
  the task's assignees), and `^` sets the project field. The popups search the destination vault, and a picked project is kept. An
  unpicked `@name` still resolves at save in that vault.
- Unit 2, third step: the popups end with "Create person/project '…'" when no result has the typed
  name. The add row offers both; Quick Entry offers people only, because projects are made in
  Projects. Quick Entry saves a created person in the same batch as the task. The add row saves
  created records first, then the task, so a failed task save can leave an extra record but never
  loses one. `*` before the caret opens the shared date picker (Tab moves into it),
  and the picked day replaces the `*` as text that the parser reads.
- Unit 2 is done. Both of its gaps are closed: the popups search a Quick Entry destination
  vault, and on iPhone and iPad the popup is a full-width tray resting on the keyboard
  (QuickAddPopupLayer) instead of an `AnchoredPopover`.

- Unit 4 is done. Tasks and notes have a lower-case `tags` field (task_tags and note_tags value
  joins in the read model). Rows show tag pills; clicking one filters a main Tasks or Notes list,
  and the filter popovers have a Tag field. `#` completes from the tags in use
  (`tagSuggestions`). Quick Entry, the add row and Promote move `#tags` out of the title into
  the field. The task and note panels edit tags with TagSetInput.
- Unit 5 is done. "Add note…" (AddNoteRow) sits above the Notes list, scoped by its filters, and
  above every related Notes section, scoped by the parent (src/domain/inlineNoteScope.ts, a
  kind-owned module of note). It is not shown in search results. Enter saves, Shift-Enter starts
  a body, and ⌘↩ saves and opens. `^`, `@` and `#` work as in the task row; date and urgency words
  stay words. `[[` in the row links an object, as in the note editor (closed since).
- Unit 3 is done. On iPhone and iPad, a focused quick-add field shows a row of `@ ^ # * !` keys
  (only `@ ^ #` for a note). It is drawn inline under the field rather than pinned to the
  keyboard: iOS scrolls the focused field above the keyboard, so the row stays in view, and no
  fixed layer is needed. A tap keeps the field's focus and types the key at the caret, with a
  space before it after a word.
- Unit 6 is done. "Add task…" and "Add note…" have the shared field dictation button. Dictated
  text goes through src/domain/spokenQuickAdd.ts: "tag x" becomes `#x` and "due Friday" becomes
  "Friday". "for / assign to <Name>" and "in the <Name> project" / "project <Name>" resolve once
  through the dictation chooser (chooseReferenceDraftValue, closest match, KIND-3). A resolved
  name is cut and becomes a chip; an unresolved one stays as words. Nothing saves until Enter.
  Quick Entry has the mic too (closed since).
- Unit 7 is done, without a second parser (no duplicate logic in Swift). The TypeScript
  parser is bundled for JavaScriptCore (scripts/build-quick-add-bundle.mjs into
  PoutineCapture/PoutineQuickAddBundle.generated.swift, checked by generated:check), as the
  merge engine is. QuickAddReader runs it in the runtime the app installs
  (PoutineMobileJSRuntime). A task capture's first line gives the due date, urgency and #tags,
  read against the day the capture was made, so planning it again gives the same files. The
  rest of the body is kept. With no runtime (an extension) or a parser failure, the capture keeps
  its words.
- Unit 7, second step: the bundle carries src/domain/captureQuickAdd.ts. Before the first plan,
  the processor asks it for the capture's names (typed @names; "for <Name>" in a dictated
  capture). It resolves each once through the device index's person resolver (the native
  choosing moment, KIND-3) and records the answers on the capture (`quickAddPeople`), so every
  plan is the same. The plan assigns the resolved people and cuts their names; a dictated
  capture also gets "tag x" and "due Friday". "@me" resolves to the vault's current user
  (CaptureVaultOption.currentUserId, closed since), and a name that matches none or several
  people stays as text.
- Unit 7, last step: a `^name` left in a task's title (a native capture's, or one typed without a
  pick) is never looked up by name (KIND-3). Instead the row shows a "Pick project ^name" pill.
  It opens ProjectPickPopover (the shared picker parts) with the name as the query, and a pick
  moves the task to that project and cuts `^name` from the title (src/app/pickTaskProject.ts).
- The key row and tray are checked on the iPhone layout (tests/playwright/quick-add.mobile.spec.ts):
  the keys show on focus, `^` types at the caret and keeps focus, and the projects popup is a
  full-width tray resting on the keyboard. A key and a tray row act on pointerdown, since the
  pointerdown that keeps the field's focus swallows the touch click.

## Design

### 1. One token parser

`parsePromotedTaskTitle` grows into `quickAddTokens.ts` in `src/domain/`, which replaces both
parsers:

```ts
parseQuickAdd(text, { today, ignore? }) → {
  title,   // text with the resolved spans cut out (Promote's omitSpans and tidy)
  tokens: Array<{
    kind: 'person' | 'project' | 'tag' | 'date' | 'urgency'
    start, end, text
    value?   // the day key for a date
  }>
}
```

- **Promote, Quick Entry and `QuickAddField` all call it** (APP-6).
  `parseQuickEntryTaskCapture`, `quickEntryTaskChips`, `removeQuickEntryTaskChip` and the two
  Quick Entry patterns are deleted. So is the yaml `dates` pattern (PROD-2, no alias).
- **Trigger rule.** A trigger character counts at the start of the text or after a space.
  `a@b.com`, `C#`, `x^2`, `issue#4`, `5*3` and `Hi!` are not tokens.
  - A trigger must be followed by a character of the word (`*fri`, `!`, then a space, counts).
    `* ` at the start of a Quick Entry line stays a bullet.
  - `@` and `^` take one word in the parser.
  - In the field, the popup query may run past a space while rows still match. That lets "@maria
    lo" find Maria Lopez.
- **Tag rule.** `#` is followed by a letter, then letters, digits, `_`, `-` or `/`, with Unicode
  letters allowed (`\p{L}`). "#12" and "#1st" stay text.
- **Dates.** Promote's rules, plus "in N days", "next week" (next Monday) and
  "3 Nov" (day first, no "of"). `ignore` lists spans the user marked "not a date" (section 2).
- **The yaml keeps what both platforms need.** RULE-1: the trigger characters, the urgency
  words and the list of short weekday forms allowed alone. Date resolution stays in TypeScript.
  Swift gets the code only if the native capture unit goes ahead (unit 6).

### 2. One field: `QuickAddField`

A new shared component, `QuickAddField.tsx` in `src/components/`. `AddTaskRow`, the new note row
and Quick Entry's first line all use it. ui-component-strategy.md gets a "Quick add field"
section naming it the one owner of typed trigger tokens (UI-1, UI-2).

**State.** The state is `{ text, chips[], notDates[] }`, owned by the field and keyed to its row
(APP-2).

- A chip is `{ kind, id?, value?, label }`.
- People and projects store an id (KIND-3). Dates store a day key. Tags store the tag text.
  Urgency stores `true`.

**Layout.**

- Chips sit at the start of the field, inside its border, styled as the pills in
  `MultiObjectReferenceInput`, with the text input after them.
- Each chip has the shared `button-x`.
- Backspace with the caret at the start of the text turns the last chip back into its text and
  puts the caret after it.

**`@` and `^`: pick from the popup.**

- Typing the trigger opens the picker, anchored to the field.
  - The query is the text from the trigger to the caret.
  - `useObjectPickerSearch` runs over `createObjectLinkSearch` for people or projects, with a new
    `objectPickerSizes` entry: quick add, 8 (READ-1).
  - `useComboboxKeys` owns the keys, so the B7 stale-result guard applies.
  - People rows use the shared people row.
- Enter or Tab picks a row: the token's text leaves the title and becomes the chip. Esc closes the
  popup and leaves the text.
- The last row is the create row: "Create person 'Maria Lopez'" or "Create project 'Garden'".
  - Picking it makes a pending chip.
  - The new record is saved in the same `saveManyObjectMutations` batch as the task (a person
    named through `splitPersonName`). No draft panel opens.
  - If the save fails, nothing is saved.
- With no read model, the popup shows the shared unavailable message (READ-5).

**`#` tags.**

- `#` opens the same kind of popup over the tags already in use (see unit 4). A space or Enter
  makes the chip from what was typed, whether or not it matched.
- Tags are case-insensitive: a tag is saved in lower case, so "#Garden" and "#garden" are one
  tag.

**Dates and urgency.**

- A date or urgency word becomes a chip when you type the space after it.
- Backspace or ⌘Z right after that turns it back into text and adds its span to `notDates`, so
  "Call Friday's supplier" can stay a title. The chip's ✕ does the same; it never deletes the
  word.
- `*` opens `OptionalDatePicker`, and `*fri` or `*nov 3` makes the date chip directly. Ordinary
  words can't express "the 3rd Thursday"; the picker can.
- `!` on its own (`!` then a space) is the Urgent chip. The urgency words (urgent, asap, critical)
  still make it too.

**Keyboard layouts and IME.**

- `^` is a dead key on US International, French and German layouts: `^` then `a` types `â`.
- The field reads triggers from the text after each input event, never from `keydown`, and does
  nothing while `isComposing`. So a `^` produced by dead key then space works, and `â` is never a
  trigger.
- iPhone puts `^` on the second symbols page. On iPhone and iPad, the field shows a small key row
  above the keyboard with `@`, `^`, `#`, `*` and `!` (Proposed). It is drawn in the web
  layer while the field has focus.

**Saving.** Enter saves; Enter while the popup is open picks a row instead.

- The row's own scope and the chips merge:
  - A chip's project or due date replaces the row's.
  - Chip assignees and tags are added to the row's.
  - Urgency is set by either.
- An `@name` with no pick resolves once, through `resolvePersonReferencesOverReader`, as Promote
  does. A unique match is assigned and cut from the title. No match, or several, stays as text.
- A `^name` or `#name` with no pick:
  - `^name` stays as text (KIND-3: nothing looks a project up by name).
  - `#name` becomes a tag (any word can be a tag).

**Saved tasks that leave the list.** In the Today list, "tomorrow" saves a task that the list no
longer shows. So does `^Garden` in another project's list.

- After such a save, the notify owner (UI-4) shows "Added to Tomorrow, not shown here" or "Added
  to Garden, not shown here", with Open.
- The row decides from the merged scope against the list's own scope, with no extra query.

**Prefilled text.** Quick Entry opens with the clipboard, the selection or a share. That text is
read the same way as typed text, with no separate path. Chips only appear for the Task kind, and
prefilled text usually opens as a Note or as Tasks. Anything read wrongly shows as a chip before
you save, and its ✕ puts the text back.

**Accessibility (UI-5).**

- The input is the combobox: `applyComboboxFieldAttributes` sets `aria-activedescendant`.
- A chip's label reads "Assignee Maria Lopez", "Project Garden" or "Due Friday 6 November".
- Its ✕ reads "Remove Assignee Maria Lopez".

### 3. The "Add task…" row

`AddTaskRow` becomes `QuickAddField` in task mode. Enter still saves and keeps focus for the
next title, Esc still clears (once with the popup closed; the first Esc closes the popup), and a
failed save still puts the text and chips back.

`createInlineTask(title, scope)` keeps its shape. The chips arrive merged into `scope`, and
`InlineTaskScope` gains `tags`. New people and projects arrive as a `pending` list that the
create path saves in the same batch.

### 4. Tags on tasks and notes

Agreed.

- **Descriptors.** `task.kind.toml` and `note.kind.toml` get a `tags` field of type `tags`, through
  the generator (KIND-1, KIND-2). Its read-model config is list, filter and full-text, like the
  card tags. The index rebuilds and nothing is migrated (STORE-7).
- **Panel.** The field draws as a tag set in the task and note panels. If there is no shared tag
  set input, ui-component-strategy.md names one first, built from the people set's pills.
- **Lists.** The task list filters get Tag. Clicking a tag chip on a row filters the list to it
  (Proposed).
- **Suggestions.** A new read-model query, behind the read-model owner (READ-4), lists the
  distinct tags in use with counts, bounded and ranked by prefix. The `#` popup searches it.
- **Promote.** Promote cuts `#tags` out of the title into the field. The STORE-4 comment in
  `quickAddTokens.ts` goes, since the field now exists.
- **Cards.** Learn cards keep their own Anki tags string. The two are not one shared tag list
  (Proposed).

### 5. An "Add note…" row

`renderDockList` gets an `addNote` option beside `addTask`, drawn at the top of every note list
The Notes list, project and person note sections, related note sections and the Inbox. It is
not drawn in search results. A note row inside a related section takes that section's scope (its
project, person or task), as `inlineTaskAddScope` does for tasks.

- The first line is the title, and Enter saves.
- Shift-Enter opens a short body below (a `TextareaInput`).
- `^` files the note, `@` adds to the note's `people`, and `#` tags it.
- `[[` in the body opens the same picker and inserts an object link.
- ⌘↩ saves and opens the note with the plain-click open mode (`openModeForClick`).

### 6. Quick Entry

Quick Entry's first line becomes `QuickAddField`. The chips are real, so the dialog's project
field and a `^` chip are one value: picking either sets both. The Tasks kind runs the parser on
every line and shows chips only for the line with the caret.

With another vault chosen as the destination:

- The pickers search that vault (`readModel.withScope(vaultId)`, as `persistQuickEntryToMountedVault`
  already reads it).
- Changing the destination clears the person and project chips, because their ids belong to the
  other vault.

### 7. Voice

`dictationButton` sits at the end of the field.

- The transcript goes through a spoken-phrase step before the parser. It looks for "for <name>",
  "assign to <name>", "in the <name> project", "project <name>", "due <date>", "tag <word>" and
  "urgent".
- People resolve through `resolvePersonReferencesOverReader`. Projects resolve through
  `chooseReferenceDraftValue`, the existing choosing moment for dictated reference text.
- A match becomes a chip, and anything else stays as text.
- Dictation never saves on its own. You look at the chips and press Enter.

### 8. iPhone and iPad

The in-app rows and Quick Entry get all of this through the shared component. The popup is the
bottom sheet above the keyboard, plus the key row from section 2.

Native capture (the Action button, Control Center, the widget, Watch and the share sheet) is unit
7, and it belongs in this plan.

- **Where it runs.** Captures are written to the outbox by the extensions and the Watch. The app
  processes them in `QuickCaptureRuntime` (PoutinePlugins), so the processing step runs where the
  device index is.
- **Tokens.** The processor reads the first sentence with the same rules: dates, `*date`, `!`,
  urgency words and `#tags`. The trigger characters, word lists and date rules come to Swift
  generated from the yaml (RULE-1). The TypeScript and Swift tests share one fixture table of
  inputs and expected tokens, so the two can't drift.
- **`@name`.** Resolves once through the device index, with Promote's rule: one match is
  assigned, and none or several stay as text.
- **`^name`.** Can't be resolved by name (KIND-3), so it stays as text. The capture's Inbox row
  shows a "Pick project ^garden" chip that opens the project picker.
- **Voice captures.** They get the spoken-phrase step from section 7 after transcription.
- **Swift verification.** The change is in PoutineMobileCore and PoutinePlugins, so it is checked
  with the offline simulator build, not `swift build`.

## Principles touched

- APP-1: nothing goes in App.tsx or AppShellInner beyond passing values.
- APP-2: field state is keyed to its row.
- APP-6: one parser replaces three.
- KIND-1 and KIND-2: tags fields through the descriptors.
- KIND-3: chips store ids, and nothing looks a project up by name.
- PROD-2: `+project` and the yaml `dates` pattern go with no alias.
- READ-1, READ-4 and READ-5: bounded searches, the tag query behind the owner, and the
  unavailable message.
- RULE-1: trigger characters and word lists in the yaml.
- STORE-7: the index rebuilds for the new fields.
- UI-1 and UI-2: shared picker and keys, one field owner.
- UI-4: the "not shown here" notice.
- UI-5: a combobox field, with labelled chips.

## Plan units

1. **One parser** (task-medium). Create `quickAddTokens.ts` from `promotedTaskTitle.ts`, with the
   new date phrases, the `ignore` spans, the tag rule and the yaml changes. Promote and Quick
   Entry (dates and urgency only) both switch to it.
   - This fixes the Quick Entry rows marked "Unit 1" in the bug table.
   - `@` in Quick Entry resolves at save through the reader, as in Promote.
   - Unit tests cover every token and every false match in the bug table, including the fixed cases.
2. **`QuickAddField`, the task row and Quick Entry** (task-high).
   - Chips, the `@` and `^` pickers, the in-batch create rows, date undo and `notDates`, the merged
     scope, the "not shown here" notice, IME handling and accessibility.
   - Quick Entry's first line, its project field sync and vault scoping.
   - The ui-component-strategy section.
   - Tests: app-level tests in `src/tests/object-workflows*` for each chip, an Electron e2e test
     for Quick Entry, and a test for a dead-key `^`.
3. **The iPhone and iPad key row** (task-medium), checked on the iPhone and iPad simulators.
4. **Tags on tasks and notes** (task-medium). The descriptor fields, the panel tag set, the list
   filter, the distinct-tags query, the `#` popup, and Promote moving `#tags`. Needs unit 2 for
   the popup.
5. **"Add note…" row** (task-medium). Needs unit 2.
6. **Voice** (task-medium). Needs unit 2.
7. **iOS native capture tokens** (task-high). As section 8: the Swift parser generated from the
   yaml, the shared fixture table, `@` through the device index, the "Pick project" chip, and
   voice phrases after transcription. Needs unit 1 (the rules and fixtures). The "Pick project"
   chip needs unit 2, and the voice phrases need unit 6.

Order: 1, then 2. After unit 2, units 3, 4, 5 and 6 are independent and can run side by side.
Unit 7's Swift parser can start right after unit 1, beside unit 2. Its picker chip and voice
phrases land once units 2 and 6 have.

## Decisions

Decided:

- `*` for the date and `!` for urgent (TickTick).
- Prefilled text is read like typed text.
- Native iOS capture is in this plan.
- The note row goes in every note list except search.
- `@name` opens the people picker as you type. An `@name` you never picked is resolved once when
  you save.
- Tags are case-insensitive, and clicking a tag on a list row filters the list to it.
- Learn card tags stay separate.
- iPhone and iPad get the key row.
- Chip text leaves the title (the proposal was adopted).
