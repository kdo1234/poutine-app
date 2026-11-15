> **Status: built and enforced.** `src/tests/loggingPolicy.test.ts` and
> `npm run native-logging:check-final` (part of `npm test`) guard the rules
> below. This doc owns the native Swift logging policy.

# Logging Architecture

## Summary

Poutine logging is owned by Poutine wrappers, not by direct calls to platform logging APIs. Runtime code must log through the shared logger contract so all events pass through the same redaction policy before they reach Electron logs, runtime diagnostics, or native diagnostics.

## Logger Boundaries

Use these entry points:

- Electron main process: `poutineElectronLogger` from `electron/logger.ts`
- Renderer/mobile TypeScript: `poutineRuntimeLogger` from `src/services/logger.ts`
- Swift runtime code: `PoutineNativeLogger` from `swift/PoutineSyncCore`

Do not use these directly in runtime code:

- `electron-log`
- `console.log`, `console.warn`, `console.error`, `console.info`, or `console.debug`
- `NSLog`
- Swift `print`/`fputs`, except for documented helper protocol or command output

Tests enforce these boundaries in `src/tests/loggingPolicy.test.ts`.

## Redaction Policy

All structured log details and exceptions must pass through `src/services/logRedaction.ts`.

The policy is one code-owned allow-list (PV1); there are no policy flags:

- only a known-safe key (`event`, `category`, `kind`, `status`, `id`, `count`, `durationMs`, and camelCase suffixes such as `…Id`, `…Count`, `…Ms`, `…At`, `…Kind`, `…Status`) keeps its value, and only when the value is token-shaped (no spaces, at most 160 characters); `userAgent` may hold spaces
- every other string becomes `[redacted:string,<length>]`; `message`, `name`, `query`, `summary`, `reason` and `excerpt` are not safe keys
- a path or URL key (`path`, `file`, `root`, `url`, `…Path`, `…Root`, `…Url`) keeps `[path:<hash>.<ext>]`, the same token for the same path
- sensitive keys (password, token, secret, cookie, API key, …) become `[redacted:secret]`; numeric token counts (`inputTokens`) stay
- numbers and booleans stay; nested objects and arrays are walked and capped
- a kept string is still scrubbed: emails `[email]`, URLs `[url]`, absolute, `~/`, `file://` and relative file paths `[path:<hash>.<ext>]`, phone numbers `[phone]`, bearer tokens, `sk-`/`pk-lf-`/`AKIA`/`ghp_`-style keys and long opaque tokens (32+ characters, not all hex) `[secret]`; an all-hex token (a SHA-256, a commit id) stays, so diagnostic logs keep their identifiers
- `redactError` keeps only `errorClass`, `code`, `status` and `frames` (file:line of each stack frame inside the app bundle); the message and the rest of the stack are dropped, because they quote note text and paths.
- redacting twice gives the same result, so a logger and the diagnostics writer can both apply it

The policy is intentionally not a user setting. Redaction protects logs regardless of vault settings, synced settings, build type, or user preference. main.log, the vault logs, runtime diagnostics, and both diagnostics exports all use it; `redaction-bypass-log-calls` in `src/tests/principleRatchets.test.ts` fails on a log write that skips it.

Known gap (SEC-7): a secret that is only hex digits, with no key-format prefix (`sk-`, `ghp_`, ...) and no `Bearer` before it, is not redacted from a value a safe key keeps or from scrubbed text. That is the price of readable hashes and commit ids (the long-token rule skips an all-hex run, `shared/contracts/log-redaction/policy.json`). A value under a sensitive key (`token`, `secret`, `apiKey`, ...) is still redacted whole, whatever its characters.

## Logging Shape

Prefer structured events:

```ts
poutineRuntimeLogger.info('vault_index.rebuild_started', {
  reason,
  objectCount,
})
```

Avoid putting user content in event names. Event names should be stable, low-cardinality strings. Put details in the structured details object so redaction and size caps can be applied consistently.

Use `exception` for thrown errors:

```ts
poutineRuntimeLogger.exception('vault_index.rebuild_failed', error, {
  reason,
})
```

## Allowed Detail Data

Good detail fields:

- counts
- booleans
- enum states
- object kind
- operation names
- duration and byte counts
- redaction-safe IDs when needed for diagnostics

Risky detail fields:

- user-authored text
- prompt, response, transcript, markdown, HTML, clipboard, raw file content
- full filesystem paths
- URLs
- access tokens, cookies, authorization headers, private keys
- complete stack traces outside `redactError`

A field that is not on the safe-key list is redacted whatever its name, so a new diagnostic field that needs its value must use a safe key and a token-shaped value (an enum, an id, a count). Never log user content to get it into a bug report.

## Native Logging

Swift code uses one shared native logging boundary:

- implementation: `swift/PoutineSyncCore/Sources/PoutineLogging/PoutineNativeLogger.swift` (the dependency-free `PoutineLogging` target of the PoutineSyncCore package, re-exported by `PoutineSyncCore`; watchOS code — `PoutineWatchCore`, the Watch app — depends on `PoutineLogging` alone)
- sink: Apple's `OSLog.Logger`
- subsystem: `app.poutine`
- categories: one kebab-case style (`vault`, `git-archive`, `sync`, `speech`, `share-extension`, `bridge`, `mlx`). `watch_capture` and `watch-capture` are the one category `watch-capture`. No second spelling.

`OSLog.Logger` is constructed only behind `PoutineNativeLogger`. App-owned Swift runtime code must not construct `Logger`, call `NSLog`, call `debugPrint`, call `dump`, call `os_log`, or use diagnostic `print`.

The Swift logger API is typed:

```swift
let logger = PoutineNativeLogger(category: "vault")

logger.info("native.vault.bootstrap.started", .safe([
  "objectCount": .int(count),
  "degradedGit": .bool(degradedGit),
]))

logger.exception("native.vault.bootstrap.failed", error, .safe([
  "phase": .string("index"),
]))
```

Swift event ids must be lowercase dot-separated names. Dynamic values never go in event names. Invalid event names are rewritten to `native.invalid_event` by the formatter.

Swift details use `PoutineNativeLogDetails` and `PoutineNativeLogValue`, not `[String: Any]`:

- `.string(String)`
- `.int(Int)`
- `.double(Double)`
- `.bool(Bool)`
- `.stringArray([String])`

The boundary formats a compact metadata string and writes dynamic detail data as OSLog private data. Event ids and coarse level/category data are public.

Native redaction is key-based:

- content-like fields redact to `[redacted]`
- secret-like fields redact to `[redacted]`
- path/URL/URI-like fields redact to `[redacted]`
- summary fields may pass through because they are already coarse summaries

Native string values also get TypeScript-equivalent PII pattern redaction even when the field name is otherwise safe:

- email addresses become `[email]`
- HTTP/HTTPS URLs become `[url]`
- Unix/macOS and Windows local paths become `[path]`
- bearer tokens become `Bearer [secret]`
- long opaque alphanumeric tokens become `[secret]`
- strings are capped at the same 1000-character limit

The replacement labels intentionally match the TypeScript logger redaction labels where the native typed metadata model allows it. Content-like fields use `[redacted]` instead of `[redacted text]` because Swift details are typed metadata, not arbitrary JSON payloads.

Never log an error's `localizedDescription` (or any other raw error text) directly: it can carry paths, URLs, filenames, or user content. Pass errors through `logger.exception(...)` or `PoutineNativeLogDetails.error(...)`, which keep only the `errorSummary` fields. The API has no free-form `message` parameter; a call site that needs detail names its fields. User-facing errors returned through a plugin API may keep contractual detail; persistent logs may not.

Use the token helper when a diagnostic needs a path or URL (it logs `[path:<hash>.<ext>]`, never a
path part), under a key named for what it is (`rootPath`, `archivePath`), and the error helper for
error context:

```swift
PoutineNativeLogValue.pathToken(url)
PoutineNativeLogDetails.error(error, fields: [
  "phase": .string("restore"),
])
```

Path summaries keep only coarse data such as last path component, extension, and kind. URL summaries keep only scheme, host presence, and optional path kind. Error summaries keep Swift type plus `NSError` domain/code.

The logger lives in `PoutineSyncCore` because the native packages that need logging either already depend on it or are expected to:

- `ios/PoutineMobileCore`
- `ios/PoutinePlugins`
- `swift/PoutineGitCore`
- `ios/PoutineWatchCore` and the Watch app (through the `PoutineLogging` product only)
- `mac/BluetoothSyncHelper`
- Mac share extension packaging through SwiftPM

Do not copy a second Swift logger implementation into a package. If a native target cannot reach `PoutineSyncCore`, fix the package dependency instead.

Protocol helper binaries may use `print(...)` only when stdout is part of their IPC protocol. Diagnostic output from those helpers must use stderr or a Poutine logging wrapper instead of stdout payload printing.

## Guardrails

The logging policy tests must fail when:

- `electron-log` is imported outside `electron/logger.ts`
- Electron runtime files use raw `console.*`
- renderer runtime files use raw `console.*` (a test harness may still print a seed or a skip reason)
- Swift runtime code uses raw `NSLog`, `debugPrint`, `dump`, `os_log`, direct `Logger`, or diagnostic `print`
- logger adapters stop importing shared redaction helpers

`npm test` runs `npm run native-logging:check-final` (`scripts/audit-native-swift-logging.mjs --check-final`), which requires zero unapproved Swift logging calls. It scans the app-owned Swift source roots (`ios/App/App/App`, the `Sources` of `ios/PoutineMobileCore`, `ios/PoutinePlugins`, `swift/PoutineSyncCore`, `swift/PoutineGitCore`, and `mac/BluetoothSyncHelper`, plus `mac/ShareExtension`; `DerivedData` and `.build` are skipped), strips comments first, and flags `NSLog`, `print`, `debugPrint`, `dump`, `os_log`, `fputs`, and `Logger(`. Its `isAllowed` function permits only:

- `Logger(...)` construction inside `PoutineNativeLogger.swift`
- `print(line)` / `print(fallback)` in `mac/BluetoothSyncHelper/Sources/PoutineLanSyncHelper/main.swift` (JSON protocol stdout)

The speech helper needs no entry: it writes protocol JSON lines through `SpeechHelperEventWriter` (`PoutineSpeechHelperCore/SpeechHelperController.swift`, `FileHandle` writes) and its `main.swift` writes a stdin-failure line to stderr with `FileHandle`.

Any new exception must be narrow, documented here, and added to `isAllowed` in the audit script (and, for `NSLog`/`print`, to `nativeLogAllowlist` in `src/tests/loggingPolicy.test.ts`, which runs a coarser file-level check).
