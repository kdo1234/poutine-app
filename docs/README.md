# Poutine Docs

One line per doc, saying what it owns: each fact has one home, and other docs point to it. `npm run docs:links:check` fails when a tracked doc is missing here. Learn pack content under `packs/ai/content/`, test fixtures and vendored code are not listed.

## Where each kind of fact lives

- Rules for agents: `AGENTS.md`.
- Architecture and principles: `docs/technical-guide.md`.
- Removed features: `docs:links:check` also fails on a removed feature's name outside a history doc, a history section or a line that records the removal.

## Start here

- [Project README](../README.md): what Poutine is, how to build it, and the links to start from.
- [Agent rules](../AGENTS.md): the one rules file for every agent and harness, and the standing product decisions.
- [Contributing](../CONTRIBUTING.md): the licence (Apache-2.0), the DCO sign-off and how to send a change.
- [User Guide](user-guide.md): what the app does and how to use it; also shown in the in-app **Docs** tab.
- [Technical Guide](technical-guide.md): the main architecture doc, with the [Architecture Principles](technical-guide.md#architecture-principles), what enforces each, and known gaps.
- [Product roadmap](product-roadmap.md): the open feature work, its order, and the only cross-feature requirements list.
- [Switching harness](switching-harness.md): how the coordinator moves to Grok or another harness: the run state, the lock, the Grok setup.

## Architecture

How the built system works. Each doc describes the code as it is.

- [Mobile iOS architecture](mobile-ios-architecture.md): the Capacitor iOS app, native plugins, Watch, LAN sync.
- [iPad power and idle](ipad-power-idle-architecture.md): power, idle and background behaviour on iPad.
- [Native contracts](native-contracts.md): the JS-to-native message contracts in `shared/contracts/`.
- [Logging architecture](logging-architecture.md): the logging contract for renderer, Electron and native Swift.
- [Schemas, rules and data-driven UI](schemas-rules-and-data-driven-ui.md): object schemas, the rules layer and what is data-driven.
- [Rules package](../shared/poutine-rules/README.md): the layout of the shared schemas and rules files.
- [Sidebar navigation](sidebar-navigation.md): the navigation registry behind the left sidebar and command palette.
- [Navigation registry table](navigation-registry.generated.md): the generated table of registry entries.
- [UI component strategy](ui-component-strategy.md): the shared UI primitives and who owns what; read before UI changes.
- [Notice channel design](design/notice-channel.md): proposal (for maintainer review, nothing built) to move app errors, the routine-notify gate and main's `notifyFailure` onto one main-to-renderer notice channel.
- [File-path link index design](design/path-link-index.md): proposal (for maintainer review, nothing built) for a read-model table of file links filled from every kind's markdown, replacing name matching in `objectIdsByContainedTexts`.
- [Remote Sync](remote-git-sync.md): syncing a vault through a git remote.
- [Shared vaults and git remotes](shared-vaults-design.md): vaults shared between people through a git server.
- [Conflict convergence](conflict-convergence-design.md): deterministic merge and converging conflict resolutions.
- [Camera capture and OCR](camera-capture-ocr-design.md): photos as page sources, Vision and Ollama OCR, the docked Mac capture window.
- [Tracker mirror](tracker-mirror.md): mirroring issue trackers into the vault.
- [In-app browser](in-app-browser-design.md): the Electron browser panel.
- [Object-table and chart blocks](object-table-block-design.md): `poutine-view` blocks.
- [Freeform paper](freeform-paper-design.md): the freeform PencilKit paper mode.
- [Quick add](quick-add-design.md): the quick-add token grammar and its parser.
- [Action registry design](design/action-registry.md): a proposal, for review, to register app actions with one owner instead of threading them through `AppShellInner`.
- [Learn module design](learn-module-design.md): the Learn module's design.
- [Learn pack contract](learn/pack-contract.md): the format of a Learn pack.
- [Learn listening mode](learn/listening-mode-design.md): the listening mode's design.
- [Concern owners](architecture/concern-owners.md): one behaviour, one implementation, and the check that enforces it.
- [Path safety](architecture/path-safety.md): path containment and atomic writes.
- [Secrets](architecture/secrets.md): the desktop and iOS secret stores.
- [Coding-agent driver](architecture/coding-agent-driver.md): the one descriptor behind Claude Code, Copilot and Codex.

## Design and decision records

Designs and decisions, some only partly built or deferred. Each opens with its status.

- [Multi-vault sessions](multi-vault-session-design.md): more than one vault open in one app.
- [Sandboxed agents](sandboxed-agents-design.md): running agents inside a sandbox.
- [Vault encryption](vault-encryption-design.md): a decision record for encryption at rest; not built.
- [Desktop on Linux and Windows](desktop-linux-windows.md): the paused plan for running the desktop app on Linux and Windows, by phase and by feature.
- [Platform copy and capability plan](platform-copy-and-capability-plan.md): Mac copy and Mac-only controls to change on Windows and Linux.
- [Windows function inventory](windows-function-inventory.md): the live Windows pass over commands, settings, and capabilities.
- [Portable sync core](portable-sync-core-decision.md): where sync and merge logic live today and the rules a non-Apple sync client must meet.
- [Android tablet build](mobile-android-mvp.md): what the deferred Android tablet build does today and the rules it follows.
- [Vault storage boundary](vault-storage-boundary-plan.md): what lives in the vault versus device-local storage, and the rules for each.

## Run and harness

- [Agent workflow](agent-workflow.md): how we run a plan with agents: the task list, slots, landing, the gates and where the run's files live.
- [Harness layout](harness-proposal.md): where the run's files live, and what a coordinator harness provides.
- [OpenCode coordinator](opencode-harness.md): the setup for an OpenCode coordinator session.
- [Writing style](writing-style.md): the writing habits to avoid in docs, app copy, plan items and agent briefs.
- [Claude Code task-high agent](../.claude/agents/task-high.md): the Claude Code definition of a high-effort task agent.
- [Claude Code task-medium agent](../.claude/agents/task-medium.md): the Claude Code definition of a medium-effort task agent.
- [Grok task-high agent](../.grok/agents/task-high.md): the Grok definition of a high-effort task agent.
- [Grok task-medium agent](../.grok/agents/task-medium.md): the Grok definition of a medium-effort task agent.
- [OpenCode coordinator agent](../.opencode/agents/coordinator.md): the OpenCode definition of the coordinator.
- [OpenCode task-high agent](../.opencode/agents/task-high.md): the OpenCode definition of a high-effort task agent.
- [OpenCode task-local agent](../.opencode/agents/task-local.md): the OpenCode definition of a local-model task agent.
- [OpenCode task-medium agent](../.opencode/agents/task-medium.md): the OpenCode definition of a medium-effort task agent.

## Guides

- [Artifactory cache](artifactory.md): one URL points every build download at a JFrog Artifactory cache.
- [Creating kinds](creating-kinds.md): adding an object kind with `npm run kind:new`.
- [Adding settings](adding-settings.md): a setting is a TOML value, generated into one table, and read through one reader.
- [Debugging playbook](debugging-playbook.md): how to debug hangs and failures in this app.
- [Code quality audits](code-quality-audits.md): duplication, dead code and race-pattern audits.
- [Horizontal checks](horizontal-checks.md): the quality, security, UX and duplication checks to run again before a large feature.
- [Security scanning](security-scanning.md): the security scanners and how to run them.
- [npm install glob warning](npm-install-vulnerability.md): the deprecated glob 7 and 8 warning `npm install` prints, the dependency chains, and the overrides that leave those copies in place.
- [Releasing](release.md): the local Mac and iOS release. It checks a clean tree, runs the full gate, signs, notarizes unless `--local`, and does not push or upload.
- [Learn authoring guide](../packs/ai/content/AUTHORING.md): how to write Learn content.
- [Learn code markers](../packs/ai/python/MARKERS.md): the markers in Learn's reference code.
- [Learn torch subset](../python/learn/TORCH_SUBSET.md): the part of torch that minitorch supports.
- [Minitorch performance](../python/learn/minitorch/PERF.md): minitorch's performance notes.
- [Learn curriculum fixture](../src/learn/domain/__fixtures__/CURRICULUM.md): the curriculum text the Learn domain tests read.
- [Poutine Clipper](../browser-extension/poutine-clipper/README.md): the browser extension.
- [CapApp-SPM note](../ios/App/App/CapApp-SPM/README.md): Capacitor's generated package folder.
- [Clibgit2 build](../swift/PoutineGitCore/Sources/Clibgit2/README.md): how the vendored libgit2 is built.
- [CSQLite build](../swift/PoutineIndexCore/Sources/CSQLite/README.md): how the vendored SQLite is built.

## Testing

- [Testing strategy](testing-strategy.md): test layers, guards, ratchet classes, developer tools and how to protect the desktop during big runs.
- [Speed of the everyday journeys](performance.md): how start, open, type, save and search are timed in the real app, the limits per system and the measured baseline.
- [Test index](test-index.md): every suite and the command that runs it.
- [Work waiting for a Mac](mac-followups.md): what was changed on Linux and has not been built or run on a Mac.
- [Source-search test cleanup](test-guard-cleanup.md): the open items from the review of tests that search source text, each with its status.
- [Source-search test cleanup: L2 and L3](test-guard-cleanup-ratchets.md): how each test in the object-id guard file and the principle ratchets file was classified.
- [GitLab multi-user test plan](gitlab-multi-user-test-plan.md): three people, seven vaults, Remote Sync and the tracker mirror against a local GitLab, Mac only.
- [Testing the coding agents by hand](testing-coding-agents.md): a one-command preflight for the bundled Claude Code, Copilot and Codex logins, then a five-step chat test per agent.

## History

Frozen records: finished plans, point-in-time audits and snapshots. They are not updated when the code moves, and the removed-feature check skips them.

