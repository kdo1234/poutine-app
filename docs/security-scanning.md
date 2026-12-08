# Local Security Scanning

Threat-model and privacy checks that are not a scanner command are [horizontal-checks.md](horizontal-checks.md) (Security). This page stays the scanner commands.

This repository uses local, free security scanners without Semgrep dashboard, PR integration, or hosted triage.

## Tools

- SAST: Semgrep Community Edition (`semgrep`), with the registry `p/default` rules and Poutine's own rules in `config/semgrep-rules/`.
- SCA: OSV-Scanner (`osv-scanner`).
- Secrets: gitleaks (`gitleaks`).
- Prose profanity check: alex's profanity rule (`alex`, pinned devDependency).
- Dependency policy: npm-package-json-lint (`npmPkgJsonLint`, pinned devDependency).

Semgrep's no-account Community Edition covers static code analysis with community rules. Semgrep's free SCA features are part of the Semgrep AppSec Platform account flow, so dependency scanning is handled locally by OSV-Scanner instead.

## Install

On macOS:

```sh
brew install semgrep osv-scanner gitleaks
```

Installed versions verified during setup:

- Semgrep `1.188.0`
- OSV-Scanner `2.4.0`
- gitleaks `8.30.1`

## Commands

Run SAST:

```sh
npm run security:sast
```

Run SAST as a failing check (`scripts/semgrep-check.mjs`: scans, then checks the report against the triage in `config/semgrep-policy.json`):

```sh
npm run security:sast:check
```

Run dependency/SCA scanning:

```sh
npm run security:sca
```

Run the dependency-policy lint (`.npmpackagejsonlintrc.json`: exact pinned versions, no caret/tilde/git/file/archive specifiers, alphabetical dependency lists, `private: true`, and no paid SaaS SDKs such as `@sentry/*` or `posthog-js` — PROD-1 in `docs/technical-guide.md#architecture-principles`). `scripts/dependency-policy-check.mjs` lints each real `package.json` and skips `node_modules`, `.claude` worktrees, and build trees:

```sh
npm run dependency-policy:check
```

Run the secret scan over every commit in the git history (`scripts/gitleaks-check.mjs`: gitleaks' default rules with the allowlists in `.gitleaks.toml`; secrets are redacted in its output; `--files <path>...` scans only those files):

```sh
npm run security:secrets:check
```

Run all four as one gate (`security:sast:check`, `security:secrets:check`, `security:sca`, then `dependency-policy:check`):

```sh
npm run security:check
```

Write an OSV JSON report:

```sh
npm run security:sca:json
```

Reports are written under `security-reports/`, which is git-ignored.

Run prose and insensitive-language checks:

```sh
npm run prose:check
```

## Coverage

Semgrep scans the repository root with `p/default`, `--oss-only`, and `--metrics=off`. The checked-in `.semgrepignore` includes `.gitignore` and excludes generated/build artifacts, dependency directories, local runtime data, and binary/media files. It intentionally does not exclude test directories because this repo treats tests as code that should be scanned. It also excludes the vendored upstream C (`swift/PoutineGitCore/Sources/Clibgit2/`, `swift/PoutineIndexCore/Sources/CSQLite/`), which Semgrep's C parser cannot read.

Poutine's own rules (`config/semgrep-rules/electron.yml`, SEC-1) fail a risky `webPreferences` value anywhere (Node integration, no sandbox or isolation, no web security, insecure content, `<webview>`, experimental or Blink features), a direct `shell.openExternal` (URLs go through `electron/externalOpen.ts`), and a `loadURL` of a literal remote URL. `electron.js` beside the rules is their fixture: `semgrep --test config/semgrep-rules` (run by `scripts/semgrep-check.test.mjs`) checks that each rule flags what its `ruleid:` lines mark and nothing on its `ok:` lines. They complement `src/tests/electron-security.test.ts`, which pins the app window's and the session policies' actual settings.

Not used, with the reason: Electronegativity (last release March 2023, 27 dependencies with an install script); ElectroNG, its successor (open source, but a desktop app with no CLI or CI mode); electron-audit (v0.1, one maintainer: too new to run inside the gate); the registry `p/typescript`, `p/nodejs`, `p/react`, `p/javascript` and `p/secrets` sets (on this tree they fire no rule `p/default` does not already run).

`security:sast:check` fails on a finding that no entry of `config/semgrep-policy.json` covers (each entry names one rule, the path globs it is suppressed in and a one-line reason; `linePattern`, when set, must match the finding's source window, so a file is not an allowlist), on an entry that matches no finding any more (an entry with `matchesOn`, a list of Node platform names, only on those systems: Semgrep on Windows reports `detect-child-process` where the Mac's does not), and on a scan error the policy does not tolerate (a file Semgrep could not parse at all, or a rule that timed out, is a file nobody scanned). A partial parse leaves part of a file unscanned, so `toleratedErrors` names each file it is accepted in, with the lines it skips and why; one in another file fails, and an entry whose file parses again fails as stale (`matchesOn` limits this the same way). An inline `import('…')` type in a generic argument is a partial parse: write a top-level `import type` instead. A Semgrep timeout (`--timeout` is `semgrepTimeoutSeconds`, 120s per rule and file, measured 2s alone for the slowest file `src/app/AppShellInner.tsx`, 9s beside 72 busy loops; the dominant rule is `unknown-value-with-script-tag` at 0.86s) is an infrastructure failure, not a finding: the check prints `infrastructure: semgrep timed out after Ns in <file> on rule <rule>` and exits 75 (`scripts/lib/infraFailure.mjs`), as does Semgrep failing to start. The gate marks it `INFRA` and fails, but vitest and the bench still run, since no check found a problem; rerun the scan. `scripts/dev/cpu-load.sh <n> -- <command>` runs a command beside a bounded CPU load it stops itself. Fix a real finding in the code; suppress a false positive with a new entry whose reason says why it is safe. Semgrep's TypeScript parser cannot read `importOriginal<typeof import('…')>()`: a new mock uses the typed form `vi.mock(import('…'), async (importOriginal) => …)` (whose stubs tsc checks against the real exports). The supply-chain rules are met by `min-release-age=7` in `.npmrc` and `exclude-newer = "7 days"` under `[tool.uv]` in each `pyproject.toml`: new releases are resolved only after a week.

OSV-Scanner runs `scan source --recursive --config osv-scanner.toml` from the repository root. `osv-scanner.toml` holds triaged vulnerability exceptions (`[[IgnoredVulns]]`); it ships with none. It finds supported dependency manifests and lockfiles, including npm and SwiftPM lockfiles in the Electron, iOS, macOS, and Swift package areas.
In the gate it runs through `scripts/osv-check.mjs`, which resolves `api.osv.dev` first: with no network the sca step fails at once (exit 75, an infrastructure failure) naming the step and the cause. Semgrep fetches `p/default` from semgrep.dev; the first online run keeps a copy in `~/.cache/poutine/semgrep/p-default.yaml` (`POUTINE_CACHE_DIR` moves it) and an offline run scans with that copy, or fails naming the missing network.

alex runs through `scripts/run-alex-prose-check.mjs`, which reads each tracked prose-bearing file and runs alex's JS API on it, keeping only the profanity rule's findings (`retext-profanities`). alex's wording rules (`retext-equality`: pronouns, gendered job titles and the like) are not part of this check. It covers tracked Markdown, HTML, TOML, YAML, JSON/JSONC, and text files, including docs, config, rule fixtures, browser extension prose, iOS manifest prose, and eval prompt configs. It intentionally does not scan raw TypeScript/Swift/CSS source files because alex reports many technical identifiers as insensitive words (`color`, `invalid`, `reject`, `actor`, `stroke`, and similar), which makes the gate noisy without improving user-facing prose. Code remains covered by type checks, lint, tests, Semgrep, and dependency scanning.

Generated, dependency, build, and report outputs are excluded through `.alexignore` and the wrapper filter: `node_modules`, `dist`, `dist-electron`, `out`, `build`, coverage output, `ios/App/App/App/public`, Swift `.build` directories, Playwright reports, `security-reports`, and `test-results`. The wrapper also skips `packs/` and `docs/learn/` (paper citations and ML vocabulary trip alex false positives), and a few generated Learn pack JSON files.

Handle alex findings in this order:

1. Rewrite wording when the finding points to avoidable prose.
2. Add a narrow alex inline ignore when one file has an intentional phrase.
3. Add a rule ID to `.alexrc` only for repeated technical false positives.
4. Exclude a path only when the file is generated, a dependency, a build output, or otherwise not repo-owned prose.

Do not add a custom profanity dictionary. The check uses alex's built-in `retext-profanities` list at `profanitySureness: 2`. That list rates some ordinary words as profane; the wrapper's `notProfane` set (for example `loser`, the record a merge discards) and `.alexrc` hold those false-positive allows, each with its reason. `scripts/run-alex-prose-check.test.mjs` checks that real profanity fails, `loser` passes, and wording rules do not run.

The vault keyword scanner remains separate:

```sh
npm run vault-keywords:check
```

That scanner derives terms from the configured local vault and checks for repo leaks. Do not merge it with alex; one checks repo prose against built-in insensitive-language rules, the other checks local vault-derived terms.

## Commit Gate

The commit gate (`scripts/gate.mjs` `securityPieces`) runs the three scanners as steps `sast`, `secrets` and `sca`:

- A commit (a known change set): Semgrep over the changed files (`semgrep-check.mjs --files`, which keeps `.semgrepignore` and reports no stale suppression), gitleaks over the changed files, and OSV-Scanner over each changed lockfile (`package-lock.json`, `uv.lock`, `Package.resolved`). A commit that changes no lockfile is not blocked by an advisory published since; the next full gate or CI run reports it.
- An unknown change set or `POUTINE_GATE_FULL=1` (a full gate): Semgrep over the whole tree (about 9 minutes), gitleaks over the whole history, OSV-Scanner over every lockfile.

Semgrep fetches `p/default` from the registry and OSV-Scanner queries osv.dev, so both steps need the network.

A gitleaks finding is removed from the change (and the secret rotated). A false positive gets an allowlist in `.gitleaks.toml` with a description that names the exact secret value (a fixture's fake token, the CryptoKit type name gitleaks captures), so a real secret in the same file or on the same line still fails. A `paths` entry skips a whole file whatever its `condition`, so only the vendored C trees are allowlisted by path.

## CI

`scripts/ci.mjs` (run by `.github/workflows/ci.yml`, one stage per step) runs `prose:check` and `dependency-policy:check` in its `repo-checks` stage, OSV-Scanner (`npm run security:sca`) in its `security` stage, Semgrep (`npm run security:sast:check`) in its `sast` stage, and gitleaks (`npm run security:secrets:check`, over the full history: the checkout fetches every commit) in its `secrets` stage; each fails when its scanner is not installed. The workflow's token is read-only (`permissions: contents: read`), so a compromised dependency in a CI run can't push or change the repository.

## Supply Chain (SC7, DL10)

- **No install scripts by default.** `.npmrc` sets `ignore-scripts=true`, so `npm ci` and `npm install` run no package's install script. `npm run deps:rebuild` (`scripts/deps-rebuild.mjs`) then runs the allowlisted ones: `npm rebuild --ignore-scripts=false` for `esbuild` and `koffi`, plus `fsevents` on Darwin only, and Electron's binary download (`node electron/electronDistInstall.cjs`, which locks `node_modules/electron/install.js` and treats an existing `Electron.app/Contents` as success). `npm run setup` is `npm ci` followed by it, and CI runs the same step after `npm ci`. electron-winstaller's script only picks a Windows 7-Zip binary and is not run. Packaging runs none either: the electron-builder config sets `npmRebuild: false` (no production dependency has a native addon to rebuild; koffi ships N-API prebuilds).
- **The allowlist is a gate.** `install-scripts-allowlist` (`scripts/lib/dependencyMinVersions.mjs`, run by `scripts/check-concern-owners.mjs`) fails when a `package-lock.json` entry with `hasInstallScript` is not esbuild, fsevents, koffi or electron-winstaller, or when there are more of them than the pinned count. A new dependency with a `postinstall` is vetted before it joins the allowlist and `deps:rebuild`.
- **Pinned actions.** Every GitHub Action in `.github/workflows/ci.yml` is pinned to a commit SHA, with its release tag in a comment (`scripts/ci.test.mjs` checks this).
- **Minimum versions.** `dependency-min-versions` holds the floor of every package a security upgrade raised: npm packages in `package-lock.json` and `package.json`, SwiftPM pins in every `Package.resolved`, the npm packages inside the generated JavaScriptCore bundles, and vendored C defines. It runs offline in the commit gate. Each upgrade raises its rows in the same commit.
- **Overrides.** `package.json` `overrides` are used only where a parent has no release with a fixed child: katex (one copy for rehype-katex and micromark-extension-math), zod under @github/copilot-sdk, uuid under xcode (@capacitor/cli) and qs under typed-rest-client (@stryker-mutator/core). Drop an override once its parent ships the fix.
- **No Dependabot or Renovate.** Nothing is pushed, so neither would run. Advisories come from `security:sca` in `scripts/ci.mjs` and the `dependency-min-versions` gate. `osv-scanner.toml` ignores only an advisory that cannot reach Poutine (code that is not compiled, or an old major used only by build tools with repo-controlled input and no fix in its line), each with a reason and an `ignoreUntil` or `effectiveUntil` date. Reviewing updates is a release-checklist step: `npm outdated`, the Electron supported-line check (stay on a supported major, not one released days ago), the SwiftPM outdated check, and an upstream security check of the vendored libgit2 and zlib.
- **Audit with dev dependencies.** Decide on `npm audit` including dev dependencies: electron is a devDependency but is the shipped runtime, so `--omit=dev` hides it.

## Runtime Hardening The Scanners Don't Check

These mechanisms are covered by unit and e2e tests rather than by the scanners (details: `docs/technical-guide.md#security-and-privacy`, SEC-1 to SEC-7 in its Architecture Principles):

- **Renderer origin and CSP.** App windows load `app://poutine/index.html` (`electron/appProtocol.ts`), which serves only the built renderer, so the CSP's `'self'` is not every `file:` URL. The CSP allows no public host in `connect-src` and no remote images, in the Electron window (a header plus a meta) and the iOS WKWebView (two metas), built by one builder (`src/domain/contentSecurityPolicy.ts`); `tests/playwright/csp.mobile.spec.ts` checks the iOS policy in WebKit. The iOS WebView stays on the app origin (`WebViewNavigationPolicy`).
- **IPC sender check.** Every Electron IPC handler serves only the app window's top-level frame on the app origin (`electron/trustedIpc.ts`).
- **Path trust.** Renderer-supplied paths are checked against exact trusted roots by realpath, writes refuse symlinks, and open-dialog picks are read-only (`electron/vaultPathTrust.ts`, `electron/readOnlyImportRoots.ts`); iOS mounts only exact vault roots (`MountedVaultRegistry`).
- **External links.** Every computed link target goes through `safeExternalUrl` (`poutine/no-raw-href` ESLint rule).
- **Coding agents.** Claude Code, GitHub Copilot, and OpenAI Codex call Poutine's read and write chat tools (`electron/codingAgentPolicy.ts`). The MCP server applies a write after approval in Poutine. Claude Code's built-in tools, including Read, Grep, Glob, and Bash, stay disallowed (`electron/codingAgentEnv.ts`). Copilot and Codex stay outside Seatbelt (SEC-3).
- **Loopback secrets.** A secret goes to a loopback URL without asking only at its own local service's default port (`electron/secretDestinations.ts`).
- **Persisted logs.** Logs main writes to disk are redacted (`electron/persistedLog.ts`, guarded by `src/tests/loggingPolicy.test.ts`).
- **Electron fuses.** Packaged builds turn off run-as-node, `NODE_OPTIONS`, the inspector flags and file:// extra privileges, and load only the integrity-checked `app.asar` (`build.electronFuses` in `package.json`).
- **Git hardening.** Every git call from main ignores repo hooks, fsmonitor, filters and diff drivers from `.gitattributes`, gpg and ssh programs, and system/global config, and treats pathspecs literally (`electron/gitCommand.ts`); a restored backup's `.git` gets a minimal config before git touches it. libgit2 (iOS, the Mac helper) reads no system, XDG or global config (`LibGit2Runtime`), and no vault commits or syncs a `.gitattributes` in any folder (`**/.gitattributes` in `shared/vault-git-exclusions.json`).
- **Relay redirects.** Main never follows a redirect with a key: the provider relay uses `redirect: 'manual'`, like the tracker and people-directory relays.
- **Frame loads.** A frame may load only an app-made blob, the Chromium PDF viewer, or about:blank and about:srcdoc, and the app protocol serves only `index.html` (`electron/navigationGuard.ts`, `electron/appProtocol.ts`). App windows keep WebRTC off non-proxied UDP.
- **Pyodide network block.** Once loaded, the Learn kernel worker deletes its network globals and refuses Python's `js` / `pyodide.http` imports (`src/learn/kernel/kernelNetworkBlock.ts`); on iOS its CSP refuses remote modules through a `blob:` bootstrap that inherits the page's CSP. macOS Learn is CPython in `PoutineSandboxHelper` and does not start that worker.
- **iOS logging.** Capacitor bridge logging is off on iOS, so the pairing code never reaches the device log (`capacitor.config.ts`, `scripts/lib/iosCapacitorConfig.mjs`).

## Network And Data Notes

Semgrep uses registry rules but `--metrics=off` disables Semgrep usage metrics. Do not use `semgrep login`, `semgrep ci`, or `--config auto` for the no-dashboard workflow.

OSV-Scanner queries OSV/deps.dev for package/version vulnerability data during normal online scans. It does not need a dashboard. Use OSV-Scanner offline database options only when a fully offline dependency scan is required.
