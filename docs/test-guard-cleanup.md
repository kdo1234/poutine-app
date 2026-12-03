# Source-search test cleanup

Open work from the review of tests that search source text. Each item ends with one status.
This file tracks only this cleanup. Delete it when no item is open.

## Statuses

- `open`: not finished.
- `done`: the change is committed, and its checks ran here and passed. A new or changed guard or test
  also failed on a planted violation.
- `needs-apple`: finishing or verifying it needs a Mac, a simulator or Apple tools. The row says what
  was written and what has not run. The old check stays until the replacement has run.
- `no-change`: looking closely showed that no change should be made. The row says why.
- `blocked`: something else stops it. The row says what.

A check is deleted only after what replaces it is shown to fail when the rule is broken.

## Earlier background work

| ID | Item | Status | Result |
|---|---|---|---|
| I1 | Bring in `0f8a3df` (branch `claude/hungry-taussig-88d380`): Linux autostart write and guard failures | done | `beeae85`. Confirmed: `resident.ts`'s `rmSync` was the only extra STORE-9 write site in `vaultChangeTriggerGuard.test.ts`. `resident.test.ts` now runs in a temp home and checks the entry, the 0700 folder, the delete and the symlink refusal. Caught: the old `rmSync` delete (guard and resident test), a dropped delete, a 0755 folder |
| I2 | Bring in `e7242cf` (branch `claude/amazing-northcutt-c8ed35`): text-test policy gap and the `local` source alias | done | `c1b83fc`. Confirmed: only `PoutineVaultPlugin` sends a source, as `VaultWriteSource.rawValue` (local-native, external, git). Added a `capacitorPlatformApi.test.ts` case for `'local'` becoming `'unknown'`, since the removed text test was the only check. Caught: the indirect-walk rule off, the `readScannedFiles` rule removed, the fixtures exclusion removed, the alias restored |

## Delete duplicate checks

| ID | Item | Status | Result |
|---|---|---|---|
| D1 | Swift/TypeScript model list, ID and default comparisons (`mobileModelCatalogParity.test.ts`); keep checks on the data and on the hint text | open | |
| D2 | `.gitignore` comparison with generated Swift (`workspaceGit.test.ts`); keep the expected rules, checked on the TypeScript value | open | |
| D3 | iPad key table and menu title comparisons (`ios-key-commands-guard.test.ts`) | open | |
| D4 | "Unknown" change source text check (`vaultChangeSourceGuard.test.ts`); decide the fallback under the no-compatibility rule | open | |
| D5 | "Learn listening player is registered" (`iosPluginClasses.test.mjs`) | open | |

## Replace with behaviour tests

| ID | Item | Status | Result |
|---|---|---|---|
| R1 | iOS bridge setup: an untrusted frame in the running app cannot call a plugin | open | |
| R2 | Mac Share extension: move the file limit and failure handling somewhere testable and test the saved results | open | |
| R3 | iOS vault listing: move the listing logic into a testable package; one file of each kind is listed | open | |
| R4 | Debug-only launch switches: a release build ignores them; keep the codebase-wide ban | open | |
| R5 | iPad menu setup: a UI test checks the menus and commands in the running app | open | |
| R6 | Paper editor people lookup: test the chosen person; then remove only the setup text checks, keep the file-access ban | open | |
| R7 | Speech error wording: generate both languages from one source | open | |
| R8 | Vault opening order: a test runs the real handler with outside edits and sees them indexed | open | |
| R9 | Required change source: a type test rejects an event without a source | open | |

## Improve the guards that stay

| ID | Item | Status | Result |
|---|---|---|---|
| K1 | Real Keychain: also block real access while tests run | open | |
| K2 | Single settings writer: restrict write access in the code itself | open | |
| K3 | Apple imports in shared Swift: use compiler checks where they cover the rule | open | |
| K4 | File-write and indexing locations: syntax-aware lint rules for TypeScript | open | |
| K5 | Plugin registration: generate the repeated Swift lists | open | |
| K6 | UI test scheduling: compare with Apple's test discovery if practical | open | |

## Large files and remaining failures

| ID | Item | Status | Result |
|---|---|---|---|
| L1 | `noBroadScanGuards.test.ts`: classify every test (behaviour, lint rule, delete, keep) and apply the clear cases | open | |
| L2 | `object-id-canonicalization-guards.test.ts`: classify every test and apply the clear cases | no-change | TG-GATE, classes in [test-guard-cleanup-ratchets.md](test-guard-cleanup-ratchets.md): 5 keep (word and text bans over TS, Swift, JSON, TOML and Markdown), 1 behaviour (the key pattern's self-test), 1 later lint candidate (clock-only ids: its same-line exemption has no AST equivalent). No test duplicates another: the project-name test also catches `` `project:${project}` ``. 7 of 7 pass |
| L3 | `principleRatchets.test.ts`: classify the tests; find the cause of its 4 failures and fix them | done | TG-GATE, classes in [test-guard-cleanup-ratchets.md](test-guard-cleanup-ratchets.md): 30 count ratchets, 3 size pins, 14 machinery self-tests, 12 product behaviour tests, 4 config checks. One failure was the jscpd case's fixture under `/tmp`, which `.jscpd.json` ignores (`**/tmp/**`); TG-BG's fix, planted back here, fails the case. The other three were not seen: 64 of 64 runs pass in the slot and the file passed in TG-BG's Linux gates |
| F1 | `gate.test.mjs`: find the cause of its 3 failures and fix them | done | TG-BG fixed the two that blocked its commit on Linux: `nodeModulesCloneArgs` used macOS-only `cp -c` (now `--reflink=auto` off macOS), and the stop test's `pgrep -f` wait matched its own shell under procps (now `[s]leep`). Each failed on a planted violation. TG-GATE: the third was not seen: 72 of 72 pass in the slot with and without `POUTINE_RUN_DIR`, and only those two failed in TG-BG's Linux gate |
| F2 | Without `POUTINE_RUN_DIR` the commit hook puts its snapshot in `<git-common-dir>/gate-wt`, under `.git/`. Vite's default `server.fs.deny` has `**/.git/**`, so every jsdom (`ui` project) test file there fails to load its setup file ("Cannot find module '/src/test/logIsolation.ts'"). For TG-GATE; the installed hook is a copy only the owner updates | done | `3bfca77`: the default is the default run dir's `gate-wt`, `<main checkout>-run/gate-wt` (`DEFAULT_RUN_DIR` in `scripts/run/runlib.py`). A `commit-msg.test.mjs` case runs the hook without `POUTINE_RUN_DIR`; planting the old `.git` location fails it. The installed hook still has the old code until the owner reinstalls it |
| F3 | Run temp folders nest (`scripts/lib/runTempRoot.mjs` uses `tmpdir()` on Linux): beside `principleRatchets.test.ts` the swiftrefs daemon socket path reached 117 bytes, over the Linux limit, so `swiftrefs.slow.test.mjs` waited until its run timeout. For TG-GATE | done | TG-BG: `runTempParent` puts a run started inside a run beside it, under the outermost `pt-runs-<uid>` (macOS already used the shared folder). New case in `runTempRoot.test.mjs`; restoring the nesting failed 2 tests |
| F4 | `semgrep-check.test.mjs` failed with EACCES before Semgrep was installed | done | `90c4e64`: on WSL the PATH holds Windows folders that cannot be searched, so a missing program spawns with EACCES, not ENOENT; the own-rules test accepts both. With semgrep off the PATH, planting ENOENT-only fails it |
| F5 | An offline `security:sast:check` (cached p/default rules) matched no suppression | done | `90c4e64`: Semgrep puts the cached file's folder before each rule id from it; here that gave 162 uncovered findings and 27 stale suppressions. `runSemgrep` maps them back to the registry ids; the cached scan then gives the online scan's 5 problems. Planting the unmapped report fails the test |
| F6 | The full-tree `security:sast:check` exits 1 with 5 problems: scan errors in `src/app/useVaultBoot.test.tsx` and `src/tests/chat-mobile.ui.test.tsx`, stale tolerations for `scripts/dev/wait-for.sh`, `scripts/heavy-run.sh` and `PoutineHomeArrival.swift` | blocked | A decision: which Semgrep version the policy is for. Here Semgrep is 1.187.0; `docs/security-scanning.md` names 1.168.0. The five files have not changed since the policy's last triage (`247dede`) except 4 added lines in `heavy-run.sh`, and the parser is the same on every OS, so the version is the likely cause (not proven: no second version here). Both TS errors are one construct, a type argument call with no arguments: `` g<typeof import('./x')>() `` fails to parse, `` g<typeof import('./x')>('./x') `` parses. No toleration was changed |
