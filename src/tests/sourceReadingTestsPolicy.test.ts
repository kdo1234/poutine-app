// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { recordRatchet } from '../test/ratchetRecord'

// TEST-1 (test behaviour, not source text; docs/technical-guide.md#architecture-principles):
// tests assert behaviour through public APIs, rendered UI, persisted output or SQLite rows.
// Reading source text in any language (`readFileSync` of a .ts/.js/.css/.html/.swift/.plist/
// .entitlements/… file, or walking a source tree) and matching it is for policy and guard
// tests only. Reading a log, events file, fixture, temp tree, JSON data or test output is not. This
// guard lists every test under src/, electron/, scripts/, eslint-rules/ and tests/ that reads source and
// compares it with the allowlist of policy guards below and the Known-gap list after it: a new
// source-reading test fails until it is either rewritten to test behaviour or added to the
// allowlist with the reason it is a policy guard. Remove an entry when its test stops reading
// source.

const sourceReadingTestAllowlist: Record<string, string> = {
  // Architecture and policy guards (the point of the test is a rule over the source).
  'scripts/linux/setup.test.mjs': 'setup script policy guard: its Node pin is package.json\'s, every pinned download has a SHA-256, and no line runs a command as root',
  'src/tests/rendererNodeImports.test.ts': 'APP-3 policy guard: no node: import is reachable from the renderer entry through static value imports (the dev app failed to build when the page helpers reached the Node-only text extractor)',
  'scripts/dev/codemods/59-flat-to-keyed.test.mjs': 'reads the .ts files the codemod rewrote in its own temp project, to check the rewrite (CFG-E0)',
  'src/tests/vaultRelativeReadGuard.test.ts': 'SEC-1 policy guard: no electron module reads a joined vault path through readVaultTextOrNull or readFileNoFollow, which follow symlinks',
  'src/tests/kindMapDepsGuard.test.ts': 'KIND-2 policy guard: no dep array names a whole per-kind map (CFG-E1)',
  'src/services/readModel/listSql.test.ts':'archive is the one archive filter: no list filter type has an archived member (CFG-B1d)',
  'src/domain/kindTypes.test.ts': 'the type-only re-export lists in types.ts and readModel/types.ts equal what the generated files declare (CFG-C5-1)',
  'src/domain/speechModelDownload.test.ts': 'wording lock: the renderer mirror matches speechSystemDownloadMessage in SpeechAnalyzerCore.swift, the one source of the missing Apple speech model sentences',
  'src/services/readModel/noBroadScanGuards.test.ts': 'READ-1/KIND-2/APP-2 source guards',
  'src/services/readModel/readModelClientGuards.test.ts': 'READ-7 source guards (index reads only through the read-model client)',
  'src/tests/agentActionApprovalGuard.test.ts': 'SEC-12: every effectful agent entry point reaches the approval owner (call graph over the handlers; L2479)',
  'src/tests/chatWriterGuard.test.ts': 'STORE-4: only chatVault.ts and the delete operation write chat/ (CFG-C8b-2)',
  'src/tests/principleRatchets.test.ts': 'architecture-principle ratchets',
  'src/app/deviceClass.test.ts': 'boot-order guard: src/main.tsx registers the device class reader before its first platform call (APP-1)',
  'electron/openFileScanWorker.entry.test.ts': 'dependency guard: the lock and the installed tree hold one esbuild',
  'src/tests/routineOwnerGuards.test.ts': 'R22b/Z12 policy: slot keys stay UTC, cron stars stay prefixes, intervals stay owned, runsOnDeviceId has one writer',
  'src/tests/keychain-test-isolation-guard.test.ts': 'Keychain policy: no Swift test reaches SecItem or the real Keychain, and only the backend calls SecItem',
  'electron/devOnlyEnv.test.ts': 'SEC-1 policy: main refuses Chromium remote-debugging switches right after the env policy, before anything else runs',
  'src/tests/appSettingsSingleWriterGuard.test.ts': 'APP-5/STORE-9 policy guard: no Swift source both names app-settings.json and writes files',
  'src/tests/swift-apple-framework-guard.test.ts': 'SYNC-5 policy: Apple-framework imports per shared Swift package target (measured zero outside adapters)',
  'src/tests/object-id-canonicalization-guards.test.ts': 'KIND-2/APP-2 id and draft-key guards',
  'src/tests/noDraftAliases.test.ts': 'APP-2/KIND-3 guard: a draft is named after its field; no draft call uses the removed aliases project, task, participant, owner or suggestion',
  'src/tests/referenceIdentityGuard.test.ts': 'KIND-3 guard: name → id resolution only at choosing moments; no draft write stores a label; removed rename-rewrite APIs stay removed',
  'src/tests/sourceReadingTestsPolicy.test.ts': 'this TEST-1 guard',
  'src/domain/mergeProof.test.ts': 'merge proof: hashes the merge engine modules\' source text and pins every kind\'s merge policy',
  'src/tests/loggingPolicy.test.ts': 'SEC-7 redacted-logging policy',
  'src/tests/workspaceGit.test.ts': 'SYNC parity: the desktop .gitignore matches generated VaultGitignore.canonicalContent',
  'src/tests/no-audio-retention.test.ts': 'no raw audio retention policy',
  'src/tests/electron-security.test.ts': 'SEC-1 window/preload hardening policy',
  'src/tests/browser-clip-source-guard.test.ts': 'negative policy: Electron main never hand-rolls document TOML (main.ts is not importable in tests; the format belongs to the shared domain writer)',
  'src/tests/quick-entry-source-guard.test.ts': 'layering policy: Quick Entry source adapters (command runner, dialog, clipboard command) never create note/task objects themselves',
  'src/platform/vaultChangeSourceGuard.test.ts': 'vault change source guard',
  'src/platform/platformApiTypes.test.ts': 'APP-3 guard: production src does not optional-call platformApi()',
  'src/tests/vaultChangeTriggerGuard.test.ts': 'STORE-11 guard: the write queue and sync reports are the only index and commit triggers',
  'src/tests/portabilityGuards.test.ts': 'PORT-1 guard: no native module, `/` paths in index and queue payloads, index files never replaced, macOS-only tools platform-guarded',
  'src/app/electronMainWiring.test.ts': 'electron/main.ts wiring guard (main registers IPC at import and is not importable in tests)',
  'src/test/setup.test.ts': 'test-harness configuration guard (vitest.config.ts)',
  'scripts/ci.test.mjs': 'CI policy: npm ci stays ignore-scripts, and deps-rebuild is the one step that rebuilds native modules with --ignore-scripts=false (SC7)',
  'scripts/native-contracts.test.mjs': 'native contract policy: every Swift CAPBridgedPlugin has a contract and matches it, and no Swift source repeats a shared limit',
  'src/platform/nativePluginContracts.test.ts': 'native contract policy: every registerPlugin call in src uses the generated contract interface',
  'src/learn/listening/spokenScript.test.ts': 'bundle boundary guard: no app module imports the build-time spoken-script modules (the one source-reading case in the file)',
  'src/components/settingsValidationCopy.test.ts': 'SG1 wording policy: one wording for a Settings failure across the Settings sources',
  'src/tests/listRowOwnerGuard.test.ts': 'UI-2 guard: every list row is built and drawn through the one owner',
  'src/tests/sectionLineOwnerGuard.test.ts': 'UI-2 guard: the section divider line is drawn once, by the section stack (CSS and TS)',
  // CSS ownership and layout policies (styles have no query API).
  'src/components/DocsPanel.test.tsx': 'CSS ownership policy (editors-docs.css)',
  'src/components/ObjectHistoryPanel.test.tsx': 'CSS ownership policy (object-history-transcript.css)',
  'src/components/SettingsPanel.test.tsx': 'CSS ownership policy (settings-controls.css)',
  'src/styles/buttonStyle.test.tsx': 'CSS button-style policy',
  'src/styles/chartColors.test.ts': 'CSS theme-token policy',
  'src/styles/cssOwnership.test.ts': 'CSS ownership policy',
  'src/styles/themeContrast.test.ts': 'Reduce Transparency policy: every backdrop-filter in src/styles yields to the one theme.css rule (A11-13)',
  'src/styles/cssSyntax.test.ts': 'CSS syntax policy',
  'src/styles/densityLayout.test.ts': 'CSS density policy',
  'src/styles/selectFocusRing.test.ts': 'CSS focus-ring policy',
  'src/styles/layoutRoles.test.ts': 'CSS layout-role policy',
  'src/styles/motion.test.ts': 'CSS motion policy',
  'src/styles/popupStyle.test.ts': 'CSS popup-style policy',
  'src/styles/scrollContainerPolicy.test.ts': 'CSS scroll-container policy',
  'src/styles/sidebarLayout.test.ts': 'CSS sidebar layout policy',
  'src/styles/chatLayout.test.ts': 'CSS chat layout policy (chat.css, buttons.css)',
  'src/styles/markdownLayout.test.ts': 'CSS markdown layout policy (markdown.css)',
  'src/styles/mobileSafeArea.test.ts': 'CSS mobile safe-area policy (mobile.css)',
  'src/styles/panelMargins.test.ts': 'CSS panel margin policy (theme.css, workspace-tabs.css)',
  // Component CSS ownership: jsdom computes no layout, so the rule a component's look depends on is checked in its stylesheet.
  'src/components/ChatContextControls.test.tsx': 'CSS ownership policy (messages.css, field-controls.css)',
  'src/components/NoticeCard.test.tsx': 'CSS ownership policy (field-controls.css, buttons.css)',
  'src/components/GitHistoryPanel.test.tsx': 'CSS ownership policy (jobs-history.css, eval.css)',
  'src/components/agentRunRevertOwner.test.ts': 'UI-2/D1d guard: one revert-run component owns the button text',
  'src/components/ModelInfoPanel.test.tsx': 'CSS ownership policy (misc-palette.css)',
  'src/components/PoutineViewBlock.test.tsx': 'CSS layout policy (poutine-view.css): cells stay nowrap and the chart follows the pane',
  // electron/main.ts wiring guards: main.ts registers IPC at import time and is not importable in tests.
  'electron/appIpc.test.ts': 'SEC-1 policy: electron/appIpc.ts registers the composed app channel table and no app:lanSync channel (main registers IPC at import and is not importable in tests)',
  'electron/binaryPayload.test.ts': 'electron/main.ts IPC wiring guard',
  'electron/externalOpen.test.ts': 'electron/main.ts IPC wiring guard',
  'electron/lanDraftFlush.test.ts': 'electron/main.ts IPC wiring guard',
  'electron/lanSyncIpc.test.ts': 'SEC-1 policy: electron/lanSyncIpc.ts registers the composed app:lanSync channel table and main registers none (main registers IPC at import and is not importable in tests)',
  'electron/lanSyncHelperPath.test.ts': 'electron/main.ts IPC wiring guard',
  'electron/lanSyncRepoSet.test.ts': 'electron/main.ts IPC wiring guard',
  'electron/quitUnloadPolicy.test.ts': 'electron/main.ts IPC wiring guard',
  'electron/readOnlyImportRoots.test.ts': 'electron/main.ts IPC wiring guard',
  'electron/telemetryOffEnv.test.ts': 'PROD-1 guard: main.ts and mlxServer.ts spawn Python children with telemetry off (not importable in tests)',
  'electron/transcriptOptions.test.ts': 'electron/main.ts IPC wiring guard (SEC-1 input validation)',
  'electron/trustedIpc.test.ts': 'SEC-1 policy guard: every IPC registration in electron/ goes through the sender-check wrapper and, with every preload call, the X#8 channel table',
  'electron/vaultFileTarget.test.ts': 'SEC-1 policy guard: index, scheduler, and copied-vault IPC use the mounted-window root check (main.ts registers IPC at import and is not importable in tests)',
  'electron/windowPlacement.test.ts': 'electron/main.ts IPC wiring guard',
  'electron/workspaceGitFlushSource.test.ts': 'electron/main.ts IPC wiring guard',
  'src/tests/optionalStartupImports.test.ts': 'startup policy: optional SDKs and koffi are not value-imported while the app starts',
  'electron/rendererCsp.test.ts': 'SEC-1 renderer CSP build wiring (index.html, electron.vite.config.ts)',
  // Native platform policy guards: Info.plist keys, entitlements and generated Swift the app's behaviour depends on.
  'src/tests/ios-lan-sync-background-guard.test.ts': 'iOS background-task registration policy (Info.plist, LAN runtime, app delegate)',
  'src/tests/networkServicesSubscribe.test.ts': 'every file that makes an HTTP request subscribes to the reachability owner or is exempt with a reason (D2, V9)',
  'src/tests/ios-no-ats-exception-guard.test.ts': 'SEC-1 policy guard: no ATS exception key in any iOS Info.plist (iOS loads https only)',
  'src/tests/ios-capture-background-guard.test.ts': 'iOS background quick-capture wiring policy (keep-alive window, BG fallback registration, background intents)',
  'src/tests/ios-native-people-guard.test.ts': 'iOS native screens read people through the device index owner, never by listing or reading person files (KIND-3, READ-1)',
  'src/tests/notificationOwnerGuard.test.ts': 'every system notification is built by the platform privacy owner, so a locked app shows no text (C5, SEC-9)',
  'src/tests/ios-lan-wake-guard.test.ts': 'iOS LAN wake policy (Info.plist background modes)',
  'src/tests/ios-capture-outbox-guard.test.ts': 'STORE-9 policy: out-of-process capture targets reach the vault only through the app\'s outbox drain',
  'src/tests/swift-file-name-rule-guard.test.ts': 'Swift attachment file names come from one sanitizer pinned to the TS rule by a shared vector',
  'src/tests/ios-mac-ollama-network-guard.test.ts': 'iOS local-network policy (Info.plist ATS and Bonjour keys)',
  'src/tests/ios-mlx-memory-entitlement.test.ts': 'iOS increased-memory entitlement policy',
  'src/tests/ios-release-push-entitlement.test.ts': 'iOS Release push entitlement policy (aps-environment production)',
  'src/tests/permission-strings-guard.test.ts': 'CW11/IN14 policy: permission prompt strings and the Apple Events entitlement (package.json, Info.plist, .entitlements)',
  'src/tests/ios-bridge-frame-guard.test.ts': 'SC2 policy: the app re-registers Capacitor\'s bridge handler behind the frame check (Swift has no test API here)',
  'src/tests/mac-share-extension-guard.test.ts': 'SM3 policy: the Mac Share extension stages every file through the shared ShareStaging and logs every failure (Swift has no test target in the gate)',
  'src/tests/ios-navigation-shortcuts-guard.test.ts': 'every App Shortcut poutine:// link has a route',
  'src/tests/ios-key-commands-guard.test.ts': 'iOS hardware key commands are the desktop command ids (the app target has no SwiftPM test target)',
  'src/tests/ios-ui-test-launch-options-guard.test.ts': 'UI-test launch switches (no animations) exist only in DEBUG app code (the app target has no SwiftPM test target)',
  'src/tests/ios-speech-background-guard.test.ts': 'iOS background audio policy (Info.plist)',
  'scripts/check-public-export.test.mjs': 'public-export policy: the shipped commit hook names no owner initial or private run path',
  'scripts/native-nightly.test.mjs': 'test-coverage policy: every UI test class in the Swift UI test targets is in a nightly suite of each device it targets',
  'scripts/lib/iosInfoPlist.test.mjs': 'STORE-11 policy: the iOS Info.plist keeps the vault out of the Files app',
  'src/tests/iosVaultListing.test.ts': 'the iOS vault listing walks the kind folders of the registry (VaultObjectDirectories.swift reads KindRegistry)',
  'src/config/mobileModelCatalogParity.test.ts': 'RULE-1 TS/Swift parity of the iPhone MLX model list',
  'src/tests/browser-extension.test.ts': 'runs the extension\'s unbundled scripts (no module build) and checks its popup CSS',
  'src/tests/kindBranchGuard.test.ts': 'KIND-1 and KIND-2 policy guard: no script edits a marked block (B3, R12)',
  'src/tests/noKindMarkersGuard.test.ts': 'KIND-1 policy guard: no tracked file carries a generator marker or anchor (CFG-H2)',
  'src/tests/sharedFilesPerKindGuard.test.ts': 'KIND-2 policy guard: shared composition files carry no more per-kind identifiers than their caps (E16)',
  'scripts/lib/iosPluginClasses.test.mjs': 'every plugin contract has a registered Swift CAPPlugin class',
  'scripts/lib/runTempRoot.test.mjs': 'FU-TEMP-LEAKS policy: every vitest and Playwright config runs the run temp folder global setup and the Swift runner scopes TMPDIR for each step',
  'scripts/lib/timingTests.test.mjs': 'gate policy: the gate and the Swift runner keep no quiet retry and the Swift runner no up-front quiet-CPU wait (it cost a commit gate 10 minutes per package)',
  'tests/support/worktreePort.test.ts': 'TEST-2 worker-cap policy over the Playwright configs',
  'scripts/heavy-run.test.mjs': 'TEST-2 policy: heavy-run.sh keeps the same IOSurface ceiling as tests/support/surfaceGuard.ts',
  'scripts/direct-run.test.mjs': 'direct-run-argv policy: the ten scripts use import.meta.main, so a symlink still runs them',
  'scripts/mac-sign.test.ts': 'RL3/DS2-01 signing policy: each packaged binary gets its own entitlements plist and identifier (package.json, .entitlements, helper Info.plists)',
  'scripts/xcode-mobile-bundle.test.mjs': 'DS2-02 policy: the Release Xcode phase sets the prod web bundle before any skip',
  'scripts/dev/swiftrefs.slow.test.mjs': 'dev-tool guard: the example Swift type its lookups rely on still exists in the package',
  'scripts/dev/new-public-repo.test.mjs': 'export tool: the temporary repo it exports holds copies of the prune and check scripts, so the export runs them',
  'scripts/mutation-check.test.mjs': 'reads its throwaway fixture repo to prove a planted mutation is restored byte for byte',
}

/**
 * TEST-1 Known gap: behaviour tests that still assert on source text, each with what keeps it
 * there. Ratchet `source-reading-behaviour-tests` (config/principle-ratchets.json) caps the
 * count; move each behaviour into a real test (Swift where it is Swift) and drop it here.
 */
const sourceReadingKnownGaps: Record<string, string> = {}

/** Every directory with tests (vitest runs all of them; Playwright specs live under tests/). */
const testDirectories = ['src', 'electron', 'scripts', 'eslint-rules', 'tests']

/** Every test file (vitest `.test.*` and Playwright `.spec.*`) under `dir`. */
function testFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    if (entry === 'node_modules' || entry === '.build') return []
    const path = `${dir}/${entry}`
    if (statSync(path).isDirectory()) return testFiles(path)
    return /\.(?:test|spec)\.(?:ts|tsx|mts|mjs|js)$/u.test(path) ? [path] : []
  })
}

/** Source in any language the repo has: web, Node, Swift/Objective-C, Apple plists and entitlements, Kotlin/Java, Python, shell, Xcode. */
const sourceExtensions = 'tsx?|jsx?|mjs|cjs|css|html|swift|plist|entitlements|mm?|h|kt|java|py|sh|xcconfig|pbxproj|storyboard'
/** Every directory that holds source. */
const sourceDirectories = 'src|electron|ios|mac|swift|android|scripts|tests|sandbox|python|browser-extension'
/** Data a test may read without reading source: fixtures, logs, events, JSON, test output. */
const dataExtensions = 'json|jsonl|ndjson|log|txt|md|toml|ya?ml|csv|xml|svg|png|webp|bin|patch|diff|zip'
const sourceFileArgument = new RegExp(`\\.(?:${sourceExtensions})['"\`]`, 'u')
const dataFileArgument = new RegExp(`\\.(?:${dataExtensions})['"\`]`, 'u')
/** A path literal to a source file in a source directory; a test file (`x.test.ts`) is not production source. */
const sourceFileLiteral = new RegExp(
  `['"\`](?:\\.{1,2}/)*(?:${sourceDirectories})/[^'"\`\\s]*?(?<!\\.(?:test|spec))\\.(?:${sourceExtensions})['"\`]`,
  'u',
)
const sourceTreeWalker = new RegExp(
  `\\breadScannedFiles\\b|\\bsourceFilesUnder\\b|\\bcssFiles\\(|readdirSync\\(\\s*(?:__dirname|stylesDir|srcRoot|['"\`](?:${sourceDirectories})\\b)`,
  'u',
)
/** A call that lists a directory. */
const directoryListing = /\b(?:readdirSync|readdir|opendirSync|opendir|globSync)\s*\(/u
/** Keeping files by a source extension: `name.endsWith('.swift')`, `/\.swift$/`, `/\.(?:ts|tsx)$/`. */
const sourceExtensionFilter = new RegExp(
  `\\.endsWith\\(\\s*['"\`]\\.(?:${sourceExtensions})['"\`]|\\\\\\.(?:\\((?:\\?:)?(?:\\w+\\??\\|)*)?(?:${sourceExtensions})(?:\\??\\|\\w+)*\\??\\)?\\$/`,
  'u',
)
/**
 * A walk root: a quoted path under a source directory (`'ios/PoutinePlugins/Sources'`, not
 * `tests/fixtures`), or a source directory as an element of an array literal (`['swift', 'mac']`).
 * A bare word elsewhere (`join(root, 'python')`) is usually a temp or fixture tree.
 */
const sourceRootLiteral = new RegExp(
  `(['"\`])(?:\\.{1,2}/)*(?:${sourceDirectories})/(?!fixtures\\b)(?:[\\w-]+/?)*\\1|\\[\\s*(?:['"\`][^'"\`\\n]*['"\`]\\s*,\\s*)*(['"\`])(?:${sourceDirectories})\\2\\s*[,\\]]`,
  'u',
)
/** The shared reader in src/tests/sourceFileScanner.ts: it returns each file's text, so the test needs no read call. */
const scannedSourceReader = /\breadScannedFiles\s*\(/u
/** A Vite `?raw` import of a source file: the module's text, not its behaviour. */
const rawSourceImport = new RegExp(`\\bfrom\\s+['"\`][^'"\`]*\\.(?:${sourceExtensions})\\?raw['"\`]`, 'u')
/** The stylesheet reader in src/styles/testCssImports.ts. */
const cssSourceReader = /\breadCssWithImports\s*\(/u
/** Matching text: a regex test/match/exec, includes or indexOf, or a toContain/toMatch assertion. */
const textMatch = /\.(?:test|match|matchAll|exec|search|includes|indexOf)\s*\(|\.(?:toContain|toMatch|toMatchInlineSnapshot|toMatchSnapshot)\s*\(/u

/** The end index (after the closing parenthesis) of the call whose `(` ends at `open`. */
function callEnd(text: string, open: number): number {
  let index = open
  let depth = 1
  while (index < text.length && depth > 0) {
    if (text[index] === '(') depth += 1
    else if (text[index] === ')') depth -= 1
    index += 1
  }
  return index
}

/** Replaces every call of `callee` (a regex source ending before the `(`) with `NAME()`. */
function blankCalls(text: string, callee: string, name: string): string {
  let out = text
  for (const match of [...out.matchAll(new RegExp(`${callee}\\s*\\(`, 'gu'))].reverse()) {
    out = `${out.slice(0, match.index)}${name}()${out.slice(callEnd(out, match.index + match[0].length))}`
  }
  return out
}

/** The argument text of every `readFileSync(…)` / `readFile(…)` call. */
function readCallArguments(source: string): string[] {
  return [...source.matchAll(/\b(?:readFileSync|readFile)\s*\(/gu)]
    .map((match) => {
      const start = match.index + match[0].length
      return source.slice(start, callEnd(source, start) - 1)
    })
}

/**
 * The test's text without what isn't a read of repo source: import specifiers (`from '…'`,
 * `import('…')`), the arguments of a process spawn (running a script is not reading it), the
 * files a test writes into its own tree (`writeFileSync(…)`, `mkdirSync(…)`, a `'path': …`
 * key of a files map), and the expected text of an assertion.
 */
function withoutNonReads(source: string): string {
  let text = source.replace(/\bfrom\s+(['"`])[^'"`]*\1/gu, 'from MODULE').replace(/\bimport\s*\(\s*(['"`])[^'"`]*\1\s*\)/gu, 'import(MODULE)')
  text = blankCalls(text, '(?<![.\\w])(?:spawn|spawnSync|execFile|execFileSync|fork|exec|execSync)', 'RUN')
  text = blankCalls(text, '\\b(?:writeFileSync|writeFile|mkdirSync|mkdir|appendFileSync|symlinkSync|linkSync)', 'WRITE')
  text = blankCalls(text, '\\.(?:toContain|toMatch|toBe|toEqual|toStrictEqual)', '.EXPECT')
  return text.replace(/(['"`])[^'"`\n]*\1\s*:/gu, 'KEY:')
}

/**
 * Heuristic: the test reads a repo source file and matches its text. A read counts when its
 * argument names a source file, or names no data file while the test names a source path or
 * walks a source tree; a `?raw` import of a source file, the stylesheet reader and the shared
 * source scanner count too. A walk is also seen when it is indirect (a helper that recurses
 * over a list of roots and collects the text into a Map, matched somewhere else): the test
 * lists directories and either keeps files by a source extension or names a source directory.
 * Reading a fixture, log, events file, temp file, JSON data or test output does not.
 */
export function readsSourceText(text: string): boolean {
  if (!textMatch.test(text)) return false
  if (rawSourceImport.test(text) || cssSourceReader.test(text)) return true
  const source = withoutNonReads(text)
  if (scannedSourceReader.test(source)) return true
  const indirectWalk = directoryListing.test(source)
    && (sourceExtensionFilter.test(source) || sourceRootLiteral.test(source))
  return readCallArguments(source).some((call) => sourceFileArgument.test(call)
    || (!dataFileArgument.test(call) && (indirectWalk || sourceFileLiteral.test(source) || sourceTreeWalker.test(source))))
}

describe('TEST-1 source-reading tests are policy guards only', () => {
  // Each example asserts on what it read, unless it is the case without a match.
  const reads = (read: string) => `const text = ${read}\nexpect(text).toContain('export')`

  it('recognises a source read that is matched, and ignores fixture, log and temp-dir reads', () => {
    expect(readsSourceText(reads("readFileSync('src/app/foo.ts', 'utf8')"))).toBe(true)
    expect(readsSourceText(reads("readFileSync(resolve(__dirname, '../styles/x.css'), 'utf8')"))).toBe(true)
    expect(readsSourceText("const all = readdirSync('src').map((f) => readFileSync(f, 'utf8'))\nexpect(all.join('')).not.toMatch(/x/)")).toBe(true)
    expect(readsSourceText("const m = /x/.exec(readFileSync('src/domain/types.ts', 'utf8'))")).toBe(true)
    expect(readsSourceText("if (readFileSync(join(root, 'electron/main.ts'), 'utf8').includes('ipcMain')) fail()")).toBe(true)
    expect(readsSourceText("import source from './Picker.tsx?raw'\nexpect(source).toMatch(/x/)")).toBe(true)
    expect(readsSourceText("const css = readCssWithImports(resolve(__dirname, './chat.css'))\nexpect(css).toContain('gap')")).toBe(true)
    // A source read that is never matched (bundled, parsed, compared whole) is not text matching.
    expect(readsSourceText("const text = readFileSync('src/app/foo.ts', 'utf8')")).toBe(false)
    expect(readsSourceText(reads("readFileSync(join(root, 'task/task_a.toml'), 'utf8')"))).toBe(false)
    expect(readsSourceText(reads('readFileSync(join(dist, `${folder}.zip`))'))).toBe(false)
    // A path the test links into its own tree is not a read of that source file.
    expect(readsSourceText("symlinkSync(script, join(repo, 'scripts/dev/node-pin.sh'))\nconst bytes = readFileSync(zip)\nexpect(bytes).toContain('pk')")).toBe(false)
    expect(readsSourceText(reads("readFileSync(join(repoRoot, 'src/learn/pack/x.generated.json'), 'utf8')"))).toBe(false)
    expect(readsSourceText("const mention = 'src/app/foo.ts'\nexpect(mention).toContain('src')")).toBe(false)
    expect(readsSourceText("import rules from '../../shared/rules/task-list.yaml?raw'\nexpect(rules).toContain('x')")).toBe(false)
  })

  it('ignores a test that reads its own log, events file, temp tree or JSON data', () => {
    // Its own log or events file, while the test names source paths for the code under test.
    expect(readsSourceText("run(['scripts/gate.mjs'])\nconst log = readFileSync(join(logDir, 'vitest.log'), 'utf8')\nexpect(log).toContain('FAIL')")).toBe(false)
    expect(readsSourceText("const events = readFileSync(join(dir, 'events.jsonl'), 'utf8')\nconst file = 'src/app/foo.ts'\nexpect(events).toMatch(/opened/)")).toBe(false)
    // Files it wrote into a temp tree, and expected output naming a source path.
    expect(readsSourceText([
      "writeFileSync(join(root, 'electron/again.ts'), 'spawn()')",
      "const tree = { 'src/app/x.ts': 'a' }",
      'const saved = readFileSync(outPath, \'utf8\')',
      "expect(saved).toContain('src/app/x.ts')",
    ].join('\n'))).toBe(false)
    expect(readsSourceText(reads("readFileSync(join(repoRoot, 'config/concern-owner-policy.json'), 'utf8')"))).toBe(false)
  })

  it('recognises source in any language, in any source directory', () => {
    expect(readsSourceText(reads("readFileSync(resolve(root, 'ios/PoutinePlugins/Sources/X.swift'), 'utf8')"))).toBe(true)
    expect(readsSourceText(reads("readFileSync(join(appDir, 'Info.plist'), 'utf8')"))).toBe(true)
    expect(readsSourceText(reads("readFileSync(join(appDir, 'App.entitlements'), 'utf8')"))).toBe(true)
    expect(readsSourceText(reads("readFileSync(resolve(extensionRoot, 'popup.js'), 'utf8')"))).toBe(true)
    expect(readsSourceText(reads("readFileSync(path, 'utf8'); const file = 'scripts/lib/x.mjs'"))).toBe(true)
    expect(readsSourceText(reads("readFileSync(path, 'utf8'); const file = 'mac/Host/App.swift'"))).toBe(true)
    expect(readsSourceText("const all = readdirSync('mac').map((f) => readFileSync(f, 'utf8'))\nexpect(all).toContain('x')")).toBe(true)
    // A script's test file is not production source.
    expect(readsSourceText(reads("readFileSync(path, 'utf8'); const file = 'scripts/lib/x.test.mjs'"))).toBe(false)
  })

  it('recognises an indirect read: a helper walks a list of roots into a Map that another helper matches', () => {
    // Planted: appSettingsSingleWriterGuard.test.ts as it was when this guard missed it. No read
    // names a file, readdirSync gets a variable, and the only match is .test() on the Map's values.
    const roots = "const swiftRoots = ['ios/PoutinePlugins/Sources', 'swift', 'mac']"
    const walk = (keep: string) => [
      'function swiftSources(): Map<string, string> {',
      '  const walk = (directory: string) => {',
      '    for (const entry of readdirSync(join(repoRoot, directory))) {',
      '      const path = join(directory, entry)',
      '      if (statSync(join(repoRoot, path)).isDirectory()) walk(path)',
      `      else ${keep}out.set(path, readFileSync(join(repoRoot, path), 'utf8'))`,
      '    }',
      '  }',
      '  for (const root of swiftRoots) walk(root)',
      '}',
      'const writers = (files: ReadonlyMap<string, string>) => [...files].filter(([, text]) => fileWrite.test(text))',
      'expect(writers(swiftSources())).toEqual([])',
    ].join('\n')
    expect(readsSourceText(`${roots}\n${walk("if (entry.endsWith('.swift')) ")}`)).toBe(true)
    // Either sign of a source walk is enough: the list of roots, or the extension filter.
    expect(readsSourceText(`${roots}\n${walk('')}`)).toBe(true)
    expect(readsSourceText(`const swiftRoots = process.argv\n${walk("if (entry.endsWith('.swift')) ")}`)).toBe(true)
    expect(readsSourceText(`const swiftRoots = process.argv\n${walk('if (/\\.(?:ts|tsx)$/u.test(entry)) ')}`)).toBe(true)
    expect(readsSourceText(`const swiftRoots = ['swift', 'mac']\n${walk('')}`)).toBe(true)
    // The shared scanner returns the text itself, so there is no read call to see.
    expect(readsSourceText("const files = await readScannedFiles(roots, { sourceExtensions })\nexpect(files.filter((file) => banned.test(file.text))).toEqual([])")).toBe(true)
    // The same walk over a temp or fixture tree is not a source read.
    expect(readsSourceText(`const swiftRoots = [join(temp, 'python'), join(temp, 'tests', 'fixtures')]\n${walk('')}`)).toBe(false)
    expect(readsSourceText(`const swiftRoots = ['tests/fixtures/demo-vault', 'python/tool/.venv']\n${walk("if (entry.endsWith('.json')) ")}`)).toBe(false)
  })

  it('ignores imports and scripts it runs rather than reads', () => {
    expect(readsSourceText(reads("readFileSync(logPath, 'utf8')\nimport { x } from '../../scripts/lib/largeVault.mjs'"))).toBe(false)
    expect(readsSourceText(reads("spawnSync(process.execPath, ['scripts/learn-audio-build.mjs']); readFileSync(manifest, 'utf8')"))).toBe(false)
  })

  it('lists exactly the allowlisted policy and guard tests and the Known-gap behaviour tests', () => {
    const files = testDirectories.flatMap(testFiles)
    expect(files.length).toBeGreaterThan(500)
    const readers = files
      .filter((file) => readsSourceText(readFileSync(file, 'utf8')))
      .sort()
    const listed = (file: string) => file in sourceReadingTestAllowlist || file in sourceReadingKnownGaps
    const added = readers.filter((file) => !listed(file))
      .map((file) => `TEST-1 ${file} reads source text: test behaviour through public/query APIs instead, or add it to sourceReadingTestAllowlist with the reason it is a policy guard.`)
    const stale = [...Object.keys(sourceReadingTestAllowlist), ...Object.keys(sourceReadingKnownGaps)].sort()
      .filter((file) => !readers.includes(file))
      .map((file) => `TEST-1 ${file} no longer reads source text: remove it from the list in this guard (and lower the ratchet if it was a Known gap).`)
    const both = Object.keys(sourceReadingKnownGaps).filter((file) => file in sourceReadingTestAllowlist)
      .map((file) => `TEST-1 ${file} is both a policy guard and a Known gap: keep one.`)
    expect([...added, ...stale, ...both]).toEqual([])
  })

  it('caps the Known-gap behaviour tests with the source-reading-behaviour-tests ratchet', () => {
    const count = Object.keys(sourceReadingKnownGaps).length
    expect(recordRatchet('TEST-1', 'source-reading-behaviour-tests', count)).toBeNull()
  })
})
