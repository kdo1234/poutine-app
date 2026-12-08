# Agent Guidance

Follow these repository-specific rules when working in this repo.

## Git Discipline

- Verify repository state with `git status --short --branch` before answering questions about committed, staged, or dirty work.
- Do not say changes are committed unless `git status` proves the tree is clean or the staged/uncommitted state is explicitly reported.
- Always add and commit all changed files before finishing a task, unless the user explicitly says not to commit.
- After committing, verify the working tree is clean and report the commit hash.
- Be cautious with Git operations. Do not discard, reset, or remove work unless the user explicitly asks and the exact stale files/commits have been identified.
- Never run an index- or worktree-changing git command (cherry-pick, reset, restore, checkout, stash, merge) in a worktree another live agent uses. Test whether a commit applies with `git merge-tree --write-tree` or a temp worktree.

## Dev App Instance

- Use `npm run dev:status` to check which Poutine dev app instance belongs to this sandbox/worktree.
- The script is backed by `scripts/dev-server-manager.mjs status` and reads this sandbox's managed app registry under `.codex/run/`.
- Do not assume a process on port `5173` belongs to this sandbox; use `npm run dev:status` or `npm run dev:url`.
- If the app seems to have multiple live Electron instances, run `npm run dev:status` before opening or restarting it; the status script prunes stale managed Electron children left behind by dev restarts.
- For Electron-only behavior, inspect the managed Electron window, not a generic browser.

## iOS Device / Simulator Builds

- Do not run `xcodebuild` directly — it packages whatever JS is already in
  `ios/App/App/App/public/` and does NOT regenerate the web bundle. Skipping
  the JS rebuild leaves the device running stale UI plus a stale build hash
  in the in-app footer (the `Dev Bundled · <sha>` label).
- The canonical sequence:
  - `npm run mobile:run` — full pipeline: builds the mobile JS bundle
    (`scripts/mobile-build.mjs` auto-stamps the current HEAD into
    `VITE_POUTINE_GIT_SHA` and appends `-dirty` when the tree is dirty),
    runs `npx cap sync ios`, runs `scripts/patch-ios-config.mjs` to
    auto-revert the regressions `cap sync` writes into
    `ios/App/App/CapApp-SPM/Package.swift` (`.v26 → .v17`,
    `swift-tools-version 5.9 → 6.0`) and `capacitor.config.json`
    (`packageClassList`), then runs `npx cap run ios --no-sync` which
    builds + installs + launches.
  - `npm run mobile:simulator:build:check -- --offline` — the simulator build gate without
    network. It skips the Pyodide vendor download when `public/pyodide/` is already cached
    (otherwise it fails naming the missing files; fill them once with `npm run learn:vendor`),
    keeps the commit stamp, `cap sync` and `patch-ios-config.mjs`, and passes
    `-disableAutomaticPackageResolution -onlyUsePackageVersionsFromResolvedFile
    -skipPackageUpdates` to `xcodebuild` when
    `ios/App/DerivedData/simulator-build-check/SourcePackages` already exists. Run it through
    `scripts/heavy-run.sh`.
  - `npm run mobile:sync` — same as above without the `cap run` step.
    Use when you want to install to a specific device via
    `xcrun devicectl device install app --device <UDID> <path/to/App.app>`
    after a manual `xcodebuild` (e.g. when targeting a connected iPad
    that `cap run` doesn't auto-discover).
- Never hand-revert `ios/App/App/CapApp-SPM/Package.swift` — running
  `npm run mobile:sync` (or `mobile:run`) does it through
  `scripts/patch-ios-config.mjs` and survives future `cap sync` runs.
- Commit your code change BEFORE running `mobile:sync`. The mobile build
  script stamps `git rev-parse HEAD` into `VITE_POUTINE_GIT_SHA` at the
  moment it runs; if your changes are still uncommitted the label gets
  the previous commit's SHA with a `-dirty` suffix, which then confuses
  the next user-visible build-label check. The right order is: commit
  → `mobile:sync` → `xcodebuild` → install.

## App Architecture

- The canonical summary of these architecture rules, with what enforces each, is `docs/technical-guide.md#architecture-principles`. Each principle has a stable ID (`STORE-1`, `READ-1`, `APP-1`, …).
- Every change states which principle IDs it touches. A change that knowingly breaks one adds a Known gap with a reason. A change that breaks a principle without a recorded Known gap is a bug.
- Before a large feature, run the checks in `docs/horizontal-checks.md` again. That file is the only copy of the list. Do not reintroduce a failure one of those checks already forbids.
- Treat `src/App.tsx` as the React composition and state-orchestration layer.
- Do not add functional domain logic, prompt-building logic, persistence helpers, parsing, scoring, formatting, or reusable algorithms to `src/App.tsx` unless the logic genuinely depends on local React state or JSX rendering.
- Prefer placing reusable code in the existing domain-specific modules under `src/domain/`, `src/eval/`, `src/services/`, `src/app/`, or `src/components/`.
- When changing `src/App.tsx`, look for nearby logic that can be extracted into a domain/service/helper module as part of the same task, while keeping UI behavior unchanged.
- Every panel must own or be keyed to its own state. Do not let panels share ambient editor, composer, selection, or queue state unless that state is intentionally global and cannot leak one panel's contents into another.
- Do not add new list, search, or preview behavior using broad in-memory vault scans, `workspaceObjects` filtering, or ad hoc object-map traversal. Use the SQLite read-model/query APIs and keep new SQL behavior behind the read-model owner boundary.

## UI Component Strategy

- Before changing UI, read `docs/ui-component-strategy.md` and identify the shared component, service, or planned abstraction that owns the behavior being changed.
- Do not create a new UI component when an existing component or planned abstraction in `docs/ui-component-strategy.md` already covers the same responsibility. Extend or reuse the documented abstraction instead.
- Panels should compose documented shared primitives instead of restyling raw inputs, buttons, lists, menus, popovers, hover layers, action bars, and object-opening logic directly.
- If a UI change reveals a missing shared primitive, update `docs/ui-component-strategy.md` in the same change with the intended ownership boundary before adding implementation.

## Adding Object Kinds

- Write a descriptor at `kinds/<kind>.kind.toml` (copy `kinds/examples/bookmark.kind.toml`; every key is
  shown in `kinds/examples/everything.kind.toml`) and run `npm run kind:new -- kinds/<kind>.kind.toml`.
- A plain kind needs no code. `kind:new` checks the descriptor (the generator refuses an unknown key),
  runs `npm run config:generate`, lists the hook modules the descriptor declares that do not exist yet,
  and runs tsc, `config:check`, `generated:check` and `rules:check`. Read `docs/creating-kinds.md` first.
- Code a kind needs (a custom panel, a body editor, a calendar entry, save or delete side effects) is one
  hook module per layer named in the descriptor's `[code]` table, each with a test; the compiler requires
  exactly the hooks the descriptor declares. Swift capture needs its enum cases and its `plan(for:)` case
  written by hand when the descriptor has a `[capture]` table.
- Never edit a generated file. There are no markers or anchors in code; do not add any.
- The generator writes whole files only (`kinds/kinds.generated.json`, `settings/settings.generated.json`,
  `src/domain/kindTypes.generated.ts`, `src/app/kindHooks/*.generated.ts` and the Swift registry);
  `npm run config:check` (part of `generated:check`) fails on drift.

## Adding Settings

- Describe a setting in `settings/<area>.settings.toml` and run `npm run generated:fix` (it runs `config:generate`
  and every other generator whose check drifts, writing only what changed). Read it with
  `readSetting` (`src/domain/settings/readSetting.ts`), never with `settings.someKey`; the guard is
  `src/tests/settingsReaderGuard.test.ts`. Docs: `docs/adding-settings.md`.
- A setting that names code (a parser, a normalizer, an effect, a label function) needs its entry in
  `src/domain/settings/settingRegistries.ts` or a `registerSettingParser` call in its owner module.
- Browser storage is touched only in `src/services/deviceStore.ts` (ESLint `no-restricted-globals`).
- A key the table gives to `main` or `native` is never written by a window.
- Plain Settings sections are `[[section]]` entries drawn by `TableSettingsSection`; other sections are
  registered in `src/components/settingsSections.tsx`. Update `docs/ui-component-strategy.md` before
  adding a new shared control.

## User Instructions

- If the user says "make no changes", inspect and explain only.
- If the user asks whether something is staged, committed, running, or dirty, verify with tools before answering.
- Do not dismiss observed UI behavior. Check the actual code, file, or app state before concluding it cannot happen.
- Use computer vision or machine control when the user explicitly asks for it.

## Eval System

- Preserve eval selection logic when changing eval behavior. Candidate ranking, generation selection, validation decisions, and champion choice must remain logically unchanged unless the user explicitly asks to change them.
- Model calls may be concurrent, but eval JSON writes, summary updates, ranking, and selection must be coordinated and serialized.
- Avoid concurrent writes to eval JSON files.
- Runtime eval prompts must include the date policy and people context.
- When copying an eval prompt back to config, use `### Date Policy` and `### People Context` sections as the stable structure. If either section is missing, insert it.
- Do not rely on exact rendered-block matching for prompt templateization.

## Working Rules For Agents

- The gate rule (one wording, everywhere): while iterating, run the tests for the files you changed, the
  type check and lint. The commit hook runs the gate on each commit; don't run the full gate yourself.
  The tests are `npx vitest run <files>`, the type check is `npx tsc -b` (`npx tsc --noEmit -p .` checks
  nothing: the root tsconfig only has references), lint is eslint on the changed files. "The tests for the
  files you changed" means the test files you changed and the tests of the modules you changed
  (`node scripts/dev/tsrefs.mjs --importers <file>`, keep the `*.test.*` paths); in Swift, only your package's
  tests, `--filter` to the classes you touched. Only the scheduled tip gate runs more: a task agent
  never runs the full suite, `npm test`, `npm run gate`, vitest on a directory or glob, `POUTINE_GATE_FULL`, the
  e2e suite or every Swift package. One e2e spec is allowed only when your change is what that spec covers and no
  unit test can show it, alone, through `scripts/heavy-run.sh --window-heavy`, at most twice per commit. A failed commit
  gate is read with one `node scripts/dev/gate-why.mjs <worktree>`; never pipe whole test or build logs
  into your context. The commit gate runs its cheap checks first (trailers, ratchets, generated files, the
  guard and snapshot tests; `scripts/lib/failFast.mjs`) and stops in seconds, naming the failing check and its fix.
- Token use comes first:
  - Who uses a symbol is a lookup, never a text search (the tools are below). Batch related searches into one
    command. Read the brief and the rules once, and plan the edit before searching.
  - Cap each command's output at about 6 KB (`head -c 6000`). A result over 8 KB stays in context for every later step.
  - Read large files by searching first and then reading only the line ranges you need, at most about 80 lines
    at a time (`electron/main.ts`, `src/app/AppShellInner.tsx` and other files of thousands of lines). Never cat
    a source file, a log, a report or a generated file.
  - Keep git output small: `--format='%h %s'`, `--stat`, one file's or one hunk's diff; no `git show` or `log -p`.
  - Keep test and build output out of context: counts and failing names only.
  - Never move bulk data (base64, exports, generated files, logs) through context: a script moves it to a file.
    If a tool only returns it inline, stop and say so.
  - A change repeated across many files (a rename, an import move, a signature change, a literal swap) is made by
    a script run once and named in the commit body, such as `scripts/dev/codemods/<id>.mjs`, with a
    dry run. Hand-edit only what the script can't decide.
- Don't start sub-agents unless the task asks you to; finish your own scope and report.
- Kill processes by exact PID only: never `pkill` or `killall`. Find them first (`pgrep -fl '<exact
  command>'` or `ps`), check the list, then `kill <pid>...`; put every option before a pattern. A trailing `pkill -f "sourcekit-lsp" -P 1` read `1` as the pattern and killed every helper
  and session job. Record the PIDs of daemons and test servers you start.
- Load experiments are bounded: never start a port-churn, connection-flood or CPU-load experiment
  that is detached (nohup or `&`) or runs past about 10 s. Run it in the foreground under `scripts/heavy-run.sh`,
  stopped before the command returns, with its PIDs recorded, and with at most 6 CPU burners: this Mac has 18
  cores shared by up to six agents and a batch gate. A detached churn script once made 138,731 loopback
  connections in 240 s and broke a batch's e2e and mobile steps for every agent on the Mac; 36 burners pushed the
  load to 95 and timed out a merge.
- Dev tools live in `scripts/dev/` (docs/testing-strategy.md "Developer tools"): who uses an exported
  TypeScript symbol is `node scripts/dev/tsrefs.mjs <Symbol>... [--in <file>] [--no-tests]` (or `--importers <file>`;
  `--find <regex>` lists the exported names matching a regex when you don't know the exact name; several names
  in one call answer each under `== <Name>`);
  Swift in `swift/*` and `mac/*` is `node scripts/dev/swiftrefs.mjs <Symbol>... [--find <regex>] --package <dir>` (rg for `ios/*`);
  a failed gate is `node scripts/dev/gate-why.mjs [worktree]`; every wait is
  `scripts/dev/wait-for.sh --pid <pid> --max <s>` or `--line <regex> --file <log> --max <s>`. Never write an
  until/while sleep loop or a `pgrep -f` wait: the PreToolUse hook in `.claude/settings.json`
  (`scripts/dev/wait-loop-guard.mjs`) refuses them.
- Run heavy commands through `scripts/heavy-run.sh <command>`: full `npm test`,
  `npm run swift:test`, simulator builds, Playwright/Electron e2e,
  `npm run ios:index:probe`. Windowless runs share five slots (`POUTINE_HEAVY_SLOTS`, default 5) and run side by side; window-heavy
  runs (and any playwright, e2e or iPad-probe command) run one at a time. Single test files can
  run directly.
- Swift: the gate is `npm run swift:test` (it runs SwiftLint first); never report bare
  `swift test` as the Swift gate.
- The commit gate skips the slow test classes (chaos, soak, kill, stress, latency/budget,
  e2e helper process, capacity/performance), listed once in `scripts/lib/slowTests.mjs`; a
  scheduled tip gate runs them with `POUTINE_GATE_FULL=1`, `POUTINE_GATE_SLOW=1` or
  `npm run gate -- --slow`. Put a new slow test in that list (docs/testing-strategy.md).
- Windows and devices: run window-heavy suites (Playwright, Electron e2e) as
  `scripts/heavy-run.sh --window-heavy <command>`: it reads `ioclasscount IOSurface`, refuses
  above 6000 and prints the count before and after. The Electron Playwright config defaults
  `POUTINE_WINDOW_DISPLAY` to `secondary` (set it yourself for other launches); Playwright at
  most 3 workers. Simulators are headless
  only — never open Simulator.app or attach a simulator panel. No physical devices unless asked.
- Never touch ~/Library/Application Support/Poutine, real vaults or the Keychain; leave the
  maintainer's `npm run dev` app alone.
- Work on your own branch; never push or merge to main unless the user asks.
- Never create claude.ai pages (Artifacts or Claude Docs): write documents as files in the repo (docs/). .claude/settings.json denies both tools.
- The PreToolUse hook (`scripts/dev/deny-guard.mjs`) also refuses: every `git push`, `--no-verify` and `git commit -n`, core.hooksPath, `git stash`, `pkill` and
  `killall`, ~/Library/Application Support/Poutine, the Keychain, and writes to .git/hooks. A refusal is
  never worked around.
- Gate bypass, the one exception to the hook refusals: the coordinator (never a task agent) may skip the commit
  gate for one change when the maintainer says so in chat for that change. It then reviews the whole staged diff
  itself (reads every hunk, checks what each test or loader change still proves), may run the fast checks the
  maintainer did not refuse (the changed TS test files, tsc, eslint), and commits with
  `git commit --no-verify --trailer "Gate-Bypass: <the maintainer's words>"`, the only form the deny guard allows.
  The report names the bypass, what was reviewed and what did not run. The scheduled tip gate still runs everything,
  and a failure it finds in a bypassed change is fixed first. A maintainer's go-ahead covers that change only.
- Run pointers:
  - The run rules in `poutine-run/rules/` (the `poutine-run` folder beside the main checkout) add to this file for
    plan agents, but never contradict it. Where they seem to, this file wins and the run rule is a bug.
  - How the plan run works (task agents, slots, the run dir, landing, the scheduled tip gate): `docs/agent-workflow.md`.
    Agents land finished commits with `python3 scripts/run/land.py`; there are no merge batches, and the heavy gates run
    on a schedule against the tip. A Claude Code session coordinates (`docs/agent-workflow.md`); OpenCode is another
    coordinator (`docs/opencode-harness.md`). Only the session holding the coordinator lock starts agents; how the run
    changes hands is `docs/switching-harness.md`.
  - The deny guard (`scripts/dev/deny-guard.mjs`) runs in Claude Code and Grok, and in OpenCode through
    `.opencode/plugins/poutine-guard.js`. It refuses every `git push` except the coordinator's exact
    `git push origin fix/review-findings`, and the other refusals listed above; a refusal is never worked around.
  - Model names: Claude Code Haiku / Sonnet / Opus map to Grok `grok-4.7-build-fast` / `grok-4.7` at medium effort /
    `grok-4.7` at high effort, for the three tiers under "Starting And Briefing Agents".
  - On a Mac, read `docs/mac-followups.md` first, while it exists: work from other systems that waits for a Mac.
  - `docs/product-roadmap.md` is the feature roadmap: only open work; its "Order of Work" section says what comes next.
- A finished task reports: commit hashes, what changed, every gate's exact numbers, anything
  deferred. Prove each new guard fails on a planted violation
  (`node scripts/mutation-check.mjs <file> --search A --replace B -- <guard tests>`, or for a Swift guard
  `... --swift <package dir> --filter <TestName>`: it plants, runs the tests expecting a test failure, and restores
  the file; a build or tool error is "mutation run invalid" (exit 2), never caught).

## Starting And Briefing Agents

- One session coordinates when several agents work at once, and only it starts agents.
- Model tiers:
  - small (for example Haiku): read-only code searches, running tests or builds and reporting the results;
  - middle (for example Sonnet): changes that can be fully specified up front;
  - strongest (for example Opus): design work, cross-cutting rewrites, and anything touching
    data integrity, sync or security.
  Review a cheaper model's work before relying on it.
- Tell each agent to keep test and build output out of its context (pass/fail counts and the failing
  tests only), to follow the gate rule above, and to search large files and read only the line ranges it
  needs.
- Tell agents not to start agents of their own unless the task needs it. Size each task so one agent can
  finish it, and never start a second agent on a scope an earlier one may still be covering.
- Don't reply to background "still waiting" notifications that change nothing.

## Working On This Project

- A question gets an answer. In the same turn, fill every free seat whose next card is already specified
  and not paused. Answering does not replace that launch. New product scope still waits for a yes: if the
  answer finds work that was not already specified, propose it and wait. Do not start, change, or message
  an agent about work the answer invented. Be precise about what a mechanism does (a check that stats every
  file is a scan).
- Problems found get fixed. When the maintainer asks for a review, an improvement or a list of gaps, fix each problem
  found or send it to whoever owns the fix at once; never ask the maintainer whether to fix it. Ask the maintainer only for real
  decisions: a design choice, a trade-off, or something outward-facing or destructive.
- Free and self-hosted software only: pick open-source, self-hosted tools and libraries (Ollama,
  whisper.cpp/MLX), never paid SaaS or paid support tiers. Pay-per-token LLM APIs
  (Anthropic, Azure, Bedrock keys) are infrastructure and fine.
- Dev and testing environment: iPhone and iPad simulators (headless, as many as needed) and the managed
  Electron app are available; don't ask before starting them. Verify changes on the real targets, not only
  in unit tests, and optimize for throughput: run independent builds and tests side by side. Several dev
  worktrees on one Mac share one LAN sync identity, so run only one Mac app when testing LAN sync.

## Product Rules

- Three desktop systems, all supported: macOS, Linux and Windows (PORT-2). A change to shared behavior is written for
  all three; it is proved on the systems whose suites ran, and the others owe theirs.
  - A sync command says what answers it on Linux and Windows (`electron/platform/syncCommandRoutes.ts`; a new command
    does not compile until it does). What a system cannot serve answers an error at once, and the interface hides it
    there. Nothing is dropped without an answer.
  - A capability is named for the one thing it gates. A call that two features need is gated by what they share, never
    by one of them (gating Remote Sync's vault setup on `lanSync` broke Connect on Linux and Windows).
  - An operating-system branch goes in `electron/platform/` and a device-type branch behind a named capability in
    `src/platform/`. The two ratchets that count the others never rise.
  - A Swift package with conditions for a system runs its tests there.
  - A landing on `fix/review-findings` needs the system you land from to have passed the same tree: run
    `node scripts/platform-verify.mjs record` there (docs/testing-strategy.md "One commit, three systems"). `land.py`
    checks that one system and prints what the others still owe; each of them runs its own suites the next time it
    records. The commit gate runs what its own system can and names what it leaves to the others.
  - Never write that a system works unless its suites ran there. Say which systems did not run.
- Speed of the everyday journeys (type, save, search, open a note) has budgets, measured in the real app on each
  system (PERF-1). A change that slows one past its budget is a bug; docs/performance.md says how to measure.
- No Android support. The `android/` tree is a deferred tablet MVP: don't change,
  build or test it, don't add Android code paths, and a native contract or plugin method needs no Android implementation.
- No backwards compatibility. The app has never shipped: any file format, settings
  format, protocol or API may change outright, existing vault data included. Never add a fallback
  reader, version branch, migration, legacy alias or deprecation path; when you find old-format or
  compatibility code, delete it. A task that asks for a migration gets the clean break instead, said in
  the commit body. Re-ask the maintainer before the first real release.
- Sync and conflict bugs: read the real data before diagnosing. Conflict records are
  `<vault>/.poutine/sync/conflicts/<deviceId>_<path>.json` (`localValue`, `remoteValue`, `objectType`,
  `path`); the LAN helper's inbox entries are `[lan-helper] {...,"kind":"conflicts"}` lines in
  `.codex/run/app.log`. Count the records, their device ids, fields and values for the object path, and
  decide the fix from them, not from the grouping code.
- GitLab target: the tracker mirror's GitLab connector is for a self-hosted GitLab Enterprise where the
  user is not an admin, so other users' emails are hidden. Key GitLab people by numeric user id (`assignee_ids`)
  as a person tracker account key; match the signed-in user through `GET /user`'s email and others only by an exact
  `public_email`; everyone else gets a one-time mapping picker of project members (name and @username).
  Never match by name. Live tests run as a non-admin in a local `gitlab/gitlab-ce` container under
  Colima, for testing only (downloading it needs no ask). The same holds for a small Ollama model a test needs and the
  JFrog Artifactory OSS image, run locally to test the mirror and registry integration. A self-hosted host may use a private CA, and
  `electron/trackerRelay.ts` uses Node's global `fetch`, which may not trust the system keychain.
- Not part of the product, so don't add them: localization (no string catalog, no locale-format work), an
  in-app reset and an uninstall section. Also not part of the product: LiteLLM, Langfuse and Obsidian import.
- Builds bundle the Claude, Codex and Copilot SDKs with their programs at pinned versions
  (`electron/codingAgentBinaries.ts`): no download on first use and no install screen. Recheck each
  vendor's redistribution terms before sharing a build with anyone else.
- `swift build` of PoutineSyncCore does not compile the iOS targets that use it (PoutineMobileCore,
  PoutinePlugins): verify an API change there with the offline simulator build.

## This File

AGENTS.md is the one project rules file for every harness; there is no CLAUDE.md, on purpose.
