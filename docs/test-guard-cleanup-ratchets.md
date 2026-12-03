# Source-search test cleanup: L2 and L3 classification

The classification behind rows L2 and L3 of [test-guard-cleanup.md](test-guard-cleanup.md), made after reading
every test body (TG-GATE). Classes, as in L1: **keep** (a source-text check no compiler or lint rule covers),
**lint** (an ESLint rule could own it), **behaviour** (it runs real code), **delete**. Delete this file with
test-guard-cleanup.md.

## L2: `src/tests/object-id-canonicalization-guards.test.ts` (7 tests)

| Test | Class | Why |
|---|---|---|
| removed object ID helper names | keep | Three names banned in TS, Swift, JSON and Markdown; a lint rule would cover only TS |
| slug terminology outside the exceptions | keep | A vocabulary rule over code and docs (Swift, TOML, Markdown too) |
| old path and prefix forms only in the restore files | keep | The retired folder names, id prefixes and directory lists, in any file type |
| APP-2 project names as draft keys | keep | Not a copy of the name/title/label test: it also catches `` `project:${project}` ``, which that one misses |
| APP-2 name-keyed keys in every spelling | behaviour | The self-test of the next test's pattern |
| APP-2 no object key from a name, title or label | keep | Every kind from `kindTypes.generated.ts`, every file type |
| APP-2 no id from the clock alone | lint (later) | TS only, but its exemption is the same line (`randomIdText(`, `++`, a counter or tag), which an AST rule cannot copy one to one |

No clear case to apply: no test duplicates another and the one lint candidate changes what counts.

## L3: `src/tests/principleRatchets.test.ts` (63 tests)

- **keep, count ratchets with a counter self-test and a planted rise** (30): APP-2 editor history, APP-1 App.tsx,
  KIND-1 descriptors, UI-1 raw form controls and hand-drawn fields, TEST-2 forks pool and literal `--maxWorkers`,
  SEC-1 single-instance lock and agent reverts, SEC-7 redaction bypass and log categories, APP-6 tool aliases,
  READ-1 FTS search (also records the real query's SQL), STORE-4 `cp` force false, component removal, serialize
  without preserve, field coercions, asset deletes and history restores, UI-2 user Python probes and `npm run`
  strings, PORT-1 `..` prefix, READ-2 swallowed parse errors, SEC-6 `git_index_add`, READ-4 recursive CTEs,
  UI-4 error-message matches, RAT-1 planned bans, import cycles and layers, typed lint hits and React Compiler hits.
  Several (raw form controls, `cp` force false, `..` prefix) are lint candidates; none is clear, since each count
  is pinned and a lint rule would count differently.
- **keep, size pins** (3): TEST-1 snapshot bytes, UI-2 jscpd percentage and clone count, UI-2 per-file baseline.
- **behaviour of the ratchet machinery and its tools** (14): the import and form-control counters, jscpd at the
  5/50 cut (TG-BG: reads `.jscpd.json` without its `**/tmp/**` ignore), the per-file clone counter, GH8 scan
  excludes, TEST-LOG and TEST-LEAK setup files (2, one runs twice), the planned-ban counters, `ratchets:measure` pin writes, ratchet outcomes, measure mode,
  the size-name policy, the typed and hook lint bad examples (2), the dependency-cruiser layer rules.
- **behaviour of product code** (12; three of them also pin a failure count): the BOM read, the 255-byte atomic rename, the 200-byte attachment name, the
  markdown and vault round trips, the untouched new note, the live-region timer, the notice ref, ⌘W under a
  modal, the MLX and Ollama prompt budgets, N26 list rows. They pass and stay; moving each beside its module
  would let the related-test selection pick it without this 2.5-minute file, a separate change.
- **config and doc consistency** (4): `ipcEvents` failure rows, the pinned mdast version, Increase Contrast
  coverage in `theme.css`, the user guide's shortcut table.

The four failures: TG-BG fixed one (the jscpd case, whose fixture under `/tmp` matched `**/tmp/**`). The other
three were not seen: its 64 test runs (63 tests, one run twice) pass in the slot, and the file passed in TG-BG's Linux commit gates.
