#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// Fails when a production file re-implements a shared concern outside the pinned allowlist.
// Patterns are the primitive shapes from docs/architecture/concern-owners.md. Counts are pinned in
// config/concern-owner-allowlist.json. A new file, or a higher count in a pinned file, fails,
// except for the style and consolidation concerns named in `warnOnRise` in
// config/concern-owner-policy.json, which print a warning instead. A count that falls never
// fails: it prints a note, and `npm run ratchets:measure` (`--measure` here) lowers the pins of
// strict concerns and sets the warnOnRise ones to their measured counts. `--write` re-pins every
// concern to the measured counts (raises included: a commit that raises a strict pin fails
// principles:check, scripts/lib/ratchetPins.mjs).
// vault-gitignore-source is not a hit count: .gitignore lines are derived from
// shared/vault-git-exclusions.json, directory roots are root-anchored, and a hand-kept
// shared/vault-gitignore.json fails. --write keeps entries it does not measure.
// dependency-min-versions and install-scripts-allowlist are tables, not hit counts
// (scripts/lib/dependencyMinVersions.mjs): minimum versions per package, Swift pin, bundled
// package and vendored C define, and the packages allowed to run npm install scripts.
// retired-names is not a hit count: the token list under checks.retired-names is the only
// exempt location. A retired folder, id prefix or kind stem anywhere else in the working
// tree fails, except a proof listed under retained. Each proof is required: a missing
// one fails, and a hit that is not one of them fails. Ordinary words and git history
// are out of scope. --write keeps the entry.
// swallowed-catch-cleanup is not a hit count: a `.catch(() => undefined)` / `.catch(() => {})`
// whose statement writes, deletes or commits fails unless checks['swallowed-catch-cleanup']
// lists the file with {match, times?, why} entries (a precise statement fragment, the sites it
// covers, and the cleanup reason). An entry that covers fewer or more sites than its `times`
// fails, so the list stays exact. --write keeps the entry.
// third-party-notices is a coverage check (scripts/lib/thirdPartyNotices.mjs): the notices name every shipped
// npm package and every vendored licence file, package.json declares its licence, every Pyodide file is hashed.
//
//   node scripts/check-concern-owners.mjs              # check the repo
//   node scripts/check-concern-owners.mjs --write      # rewrite the allowlist from the repo
//   node scripts/check-concern-owners.mjs --measure    # lower strict pins that fell, measure warnOnRise ones
//   node scripts/check-concern-owners.mjs --root DIR --allowlist FILE --policy FILE
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { vaultGitignoreLinesFromExclusions } from '../electron/vaultGitExclusions.ts'
import { markdownTextLines } from '../src/domain/markdownLineEndings.ts'
import { compareCodePoints } from '../src/domain/compareCodePoints.ts'
import { escapeRegExp } from '../src/domain/regExpEscape.ts'
import { dependencyMinVersionProblems, installScriptProblems } from './lib/dependencyMinVersions.mjs'
import { errorClassConsumedProblems } from './lib/errorClassConsumed.mjs'
import { mockExportKeyProblems } from './lib/mockExportKeys.mjs'
import { thirdPartyNoticeProblems } from './lib/thirdPartyNotices.mjs'
import { walkRepoFiles } from './lib/scanExcludes.mjs'
import { literalVersionHits } from './lib/versionSource.mjs'

const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const defaultAllowlist = join(repo, 'config/concern-owner-allowlist.json')
const defaultPolicy = join(repo, 'config/concern-owner-policy.json')
const roots = ['electron', 'scripts', 'src', 'ios', 'mac', 'swift', 'python', 'sandbox']
// On top of the shared scan excludes (scripts/lib/scanExcludes.mjs): fixture data and the other public/ assets.
const extraSkipDirs = ['public', 'fixtures', '__fixtures__']
const extensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.swift', '.py'])
const mockSourceExtensions = new Set(['.ts', '.tsx', '.mjs'])
const errorClassExtensions = new Set(['.ts', '.tsx', '.mts', '.mjs', '.js', '.cjs'])

// X4: a second search ranker (bm25 SQL or a whitespace-split lowercase query).
const searchRanker = /\bbm25\(|LowerCase\(\)\.split\(\/\\s\+\/\)/g
// R9b: a hand-built object picker. A result listbox outside the list primitives, a debounced
// search hook of its own, a raw picker/result/option/lookup limit, or an object search asked for
// a literal number of rows. Build on src/components/objectPicker.ts and objectPickerSizes.
const handBuiltPicker = /\brole=["'{]+listbox\b|\buseDebounced\w*Search\s*\(|\b(?=\w*Limit\s*=\s*\d)\w+?(?:Picker|Result|Option|Lookup)\w*Limit\s*=\s*\d+|\b(?:search|searchObjectReferences|referenceSearch|forKind\([^()\n]*\))(?:\?\.)?\((?:\s*\n)?[^,()\n]+,\s*\d+\s*\)/g
// B6: one combobox keyboard owner (src/components/comboboxKeys.ts). A file that renders a result
// list (a listbox, ResultList or ReferenceResultList) and compares a key to ArrowDown/ArrowUp/
// Home/End, or writes its own aria-activedescendant, handles combobox keys outside the owner; a
// role="combobox" anywhere outside the owner is a combobox wired by hand.
const comboboxList = /\brole=["'{]+listbox\b|<(?:Reference)?ResultList\b/u
const comboboxListKey = /(?:===|!==|case)\s*['"](?:ArrowDown|ArrowUp|Home|End)['"]|['"](?:ArrowDown|ArrowUp|Home|End)['"]\s*(?:===|!==)|\baria-activedescendant=/g
const comboboxRole = /\brole=(?:["']combobox\b|\{[^}\n]*['"]combobox['"])|\brole:\s*['"]combobox['"]/g
/** @param {string} text */
function handBuiltComboboxKeys(text) {
  const code = codeWithoutComments(text)
  return countMatches(code, comboboxRole) + (comboboxList.test(code) ? countMatches(code, comboboxListKey) : 0)
}
// Starting a process. Strict in production code (child-process). scripts/ is not counted (89c);
// child-process-script is a strict cap and only falls.
const childProcess = /\b(?:spawn|spawnSync|execFile|execFileSync|execSync|fork)\s*\(|\bposix_spawn\b|\bPopen\s*\(/g
// Killing or signalling a process. Strict everywhere it is scanned.
const processSignal = /\bSIG(?:KILL|TERM)\b|\.kill\s*\(|\bprocess\.kill\s*\(|['"]SIG['"]\s*\+\s*['"](?:KILL|TERM)['"]|['"]kil['"]\s*\+\s*['"]l['"]/g
// PF4: a git call never lists paths in argv (`'--', ...paths`): they go over stdin with --pathspec-from-file (gitPathspecCall).
const gitArgvPathSpread = /['"]--['"]\s*,\s*\.\.\./g
// PF5: a child-process data handler never decodes each chunk on its own (a character split across two reads breaks);
// chunks are collected as Buffers and decoded once at close (commandRunner), or the stream has setEncoding.
const chunkDecode = /String\(chunk\)|\+=\s*chunk\b/g
// W12b / CH7: a network call takes a time limit through src/domain/fetchTimeout.ts; a bare `fetch(` is pinned per file
// (a file that passes its own signal stays pinned until it moves onto the owner).
const bareFetch = /(?<![.\w])fetch\(/g
// V9/D2: reading the OS network signal, or wording a failed connection, outside the owners (network-error-owner).
const networkErrorOwnerHits = /\bnavigator\.onLine\b|\bnet\.isOnline\b|\bNWPathMonitor\s*\(|['"`]Unable to connect\b/g
// C10: a retry's growing wait (`2 ** attempt`, `base * (attempt + 1)`) is computed only in src/domain/backoff.ts.
// A numeric power (`2 ** 53`) is not a wait. Test helpers are scanned, so a wait there is still a second backoff.
// QUIT-HANG / 55b: a wait that gives up (a deadline, a timeout, an abort) races through an AbortSignal
// (src/domain/fetchTimeout.ts requestSignal) or the shutdown deadline (electron/appShutdown.ts); a `Promise.race([...])`
// whose own arguments name a timer, deadline or abort is hand-rolled and pinned per file. A pool race on workers is not.
const handRolledAbort = /Promise\.race\(\[?[^\n]*(?:setTimeout|[Tt]imeout|timedOut|[Dd]eadline|[Aa]bort|sleep)|Promise\.race\(\[\s*\n(?:[^\n]*\n){0,6}?[^\n]*(?:setTimeout|[Tt]imeout|timedOut|[Dd]eadline|[Aa]bort|sleep)/g
// UI-2 / SEC-7: an HTTP failure is an HttpError and a Retry-After is read only by the HTTP client owners
// (src/domain/httpClient.ts, httpRetry.ts, backoff.ts, trackerMirror/trackerHttp.ts); a second `*Http*Error` / `*Fetch*Error`
// class or a second Retry-After reader is a hand-rolled client.
const handRolledHttpClient = /\bclass \w*(?:Http|Fetch)\w*Error\b|\bparseRetryAfterMs\(|\.get\(['"]retry-after['"]\)|\[['"]retry-after['"]\]/gi
const backoffArithmetic = /\b2 \*\* (?!\d)|\* \(attempt/g
// IN6: a long-lived child in electron/ starts through electron/processSupervisor.ts (its own process group, recorded so
// the next launch reaps it after a crash); a bounded command runs through electron/commandRunner.ts. A direct `spawn(`
// (or `spawn` imported under another name) anywhere else in electron/ is pinned per file.
const directSpawn = /(?<![.\w])spawn\s*\(|\bspawn as \w+/g
// MB-4: a long-lived model server started through the supervisor must pass idleTimeoutMs,
// including a spawn written in the supervisor owner (scanOwners on that check).
const modelServerSpawn = /(?<![.\w])(?:spawnSupervised|spawn)\s*\(/g
// electron/taskkillTree.ts is the one Windows tree kill: a lean file plain node loads (scripts/lib/runWithTimeout.mjs), so it cannot go through the supervisor.
const supervisedSpawnOwners = new Set(['electron/processSupervisor.ts', 'electron/commandRunner.ts', 'electron/taskkillTree.ts'])

function matchingParen(text, openIndex) {
  let depth = 0
  let quote = ''
  for (let i = openIndex; i < text.length; i += 1) {
    const char = text[i]
    if (quote) {
      if (char === '\\') { i += 1; continue }
      if (char === quote) quote = ''
      continue
    }
    if (char === "'" || char === '"' || char === '`') { quote = char; continue }
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

/** Model-server spawns (`mlx-server` or `mlx_lm.server`) whose call does not pass idleTimeoutMs. */
function modelServerSpawnsMissingIdle(text) {
  modelServerSpawn.lastIndex = 0
  let hits = 0
  for (const match of text.matchAll(modelServerSpawn)) {
    const open = match.index + match[0].length - 1
    const end = matchingParen(text, open)
    if (end < 0) continue
    const body = text.slice(match.index, end + 1)
    const modelServer = /['"]mlx-server['"]/.test(body) || body.includes('mlx_lm.server')
    if (modelServer && !body.includes('idleTimeoutMs')) hits += 1
  }
  return hits
}
const isScriptPath = (rel) => rel.startsWith('scripts/')
// Developer tools under scripts/dev/ (daemons, wait loops) and the run-support scripts under scripts/run/
// never ship and touch no vault: the strict process, raw-fs, path and symlink concerns skip them.
const notDevTool = (rel) => !rel.startsWith('scripts/dev/') && !rel.startsWith('scripts/run/')
// Concern hit counts skip scripts/, except a newline split (one helper), the script child-process count and the file
// concerns on a script that opens an existing user or app vault. A script that only builds a
// temp or fixture vault is not in this set. scripts/dev and scripts/run are still skipped by
// notDevTool; these paths are counted for the file concerns anyway.
const fileRuleIds = new Set(['atomic-write', 'vault-fs-raw', 'dir-create', 'symlink-probe', 'path-contain'])
export const realVaultScripts = new Set([
  'scripts/audit-vault-keyword-leaks.mjs',
  'scripts/dev/ios-open-panel.mjs',
  'scripts/invariant-violations.mjs',
  'scripts/lib/soak/simLeg.mjs',
])
const scriptHitCounts = (check, rel) => !isScriptPath(rel)
  || check.id === 'line-split'
  || check.countsScripts === true
  || (fileRuleIds.has(check.id) && realVaultScripts.has(rel))
// Test support under src/test/ (git and temp-folder fixtures shared by test files) never ships either: the
// child-process, raw-fs and directory-create concerns skip it, as they skip the test files that use it.
const notDevToolOrTestSupport = (rel) => notDevTool(rel) && !rel.startsWith('src/test/')
/**
 * Y16: style rules whose selector has `:hover` outside an `@media (hover: hover)` block (touch
 * screens keep a tapped element hovered). Comments and strings are skipped.
 */
function unguardedHoverRules(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const parents = []
  let start = 0
  let hits = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '{') {
      const prelude = text.slice(start, index).split(';').at(-1).trim()
      if (!prelude.startsWith('@') && prelude.includes(':hover') && !parents.some((parent) => /\(\s*hover\s*:\s*hover\s*\)/.test(parent))) hits += 1
      parents.push(prelude)
      start = index + 1
    } else if (char === '}') {
      parents.pop()
      start = index + 1
    } else if (char === ';') start = index + 1
  }
  return hits
}
// Asking the OS for a permission (Z13): only the permission owners ask, so every denial
// carries its `permission-<kind>` code and the notify owner's Open Settings notice.
// R21: a consent's settings key, named outside the consent owner, is a second consent store.
// peopleDirectoryConsentByVault also counts unquoted (`{ peopleDirectoryConsentByVault: ... }`), the form an
// e2e seed uses. remoteEmbeddingConsentHost stays quoted: that word is also a variable name.
const consentKeyUse = /['"`](?:browserHistoryToolConsent|remoteEmbeddingConsentHost|peopleDirectoryConsentByVault)['"`]|\bpeopleDirectoryConsentByVault\b|\bconsentSettingKeys\b/g
const rawPermissionRequest = /\bgetUserMedia\s*\(|\brequestAccess\s*\(\s*for:|\brequestRecordPermission\b|\.requestAuthorization\s*[({]|\brequest(?:WhenInUse|Always)Authorization\s*\(|\bNotification\.requestPermission\s*\(/g
// A close call (setOpen(false), onClose(), close()) followed within three lines by `.focus(`.
const recurrencePickerCopy = /\b(?:parseTaskRecurrence|formatTaskRecurrence|parseCronPreset|formatCronPreset)\b|className="recurrence-picker|label="Cron expression"/g
const adHocFocusRestore = /\b(?:set\w*(?:Open|Visible|Shown|Expanded)\(\s*false\s*\)|on(?:Close|Dismiss|Cancel)\w*\(\)|close\w*\(\))[^\n]*\n(?:[^\n]*\n){0,2}[^\n]*\.focus\(/g
const secretArgv = /(?:--env\b|--env-file\b|['"]--['"]\s*\+\s*['"]env['"]|\b(?:add|set|push|append)Env\w*\s*\().{0,180}(?:TOKEN|API_KEY|_SECRET|Authorization|Bearer)|(?:TOKEN|API_KEY|_SECRET|Authorization|Bearer).{0,180}(?:--env\b|--env-file\b|['"]--['"]\s*\+\s*['"]env['"]|\b(?:add|set|push|append)Env\w*\s*\()/g
const approvalSentinel = /\\u0000absent|absentPreviewField|storedNulPrefix|String\.fromCharCode\(\s*0\s*\)/g
const modeOrTemp = /0o600|0o644|0o700|0o755|mode\s*:\s*0o|\.tmp\b|['"]wx['"]/
const atomicWrite = /(?<!function )(?<!func )\bwriteFile(?:Sync)?\s*\(|\brename(?:Sync)?\s*\(|\bData\.write\s*\(|\bopenSync\s*\([^)\n]*['"]wx['"]|\bO_NOFOLLOW\b|['"]write['"]\s*\+\s*['"]File/g
// Raw filesystem mutations in a file that imports node:fs. electron/atomicWrite.ts is the owner
// (skipped). Vault IPC methods named writeFile are not this. A one-argument writeSync(patch)
// is a settings method, not fs.writeSync, so the fs call needs a comma. CH1: also symlink, chmod,
// utimes, cp, truncate, createWriteStream and an open with a write flag; FU-VAULTOWNER: also rmdir,
// a hard link, writev, an unprefixed `fs` import and a dynamic import of fs; a mkdir is dir-create.
const nodeFsImport = /from ['"](?:node:)?fs(?:\/promises)?['"]|(?:require|import)\(\s*['"](?:node:)?fs(?:\/promises)?['"]\s*\)/
const vaultFsRaw = /(?<!function )(?<!func )\b(?:writeFile(?:Sync)?|appendFile(?:Sync)?|copyFile(?:Sync)?|rename(?:Sync)?|unlink(?:Sync)?|rm(?:Sync)?|rmdir(?:Sync)?|linkSync|(?:fs|fsp|promises)\.link|writev(?:Sync)?|symlink(?:Sync)?|l?chmod(?:Sync)?|l?utimes(?:Sync)?|cp(?:Sync)?|f?truncate(?:Sync)?|createWriteStream)\s*\(|(?<![\w.])writeSync\s*\([^)\n]*,|\bfs\.writeSync\s*\(|(?<!function )\bopen(?:Sync)?\s*\([^)\n]*(?:['"][wa]x?\+?['"]|['"]r\+['"]|\bO_(?:WRONLY|RDWR|CREAT|TRUNC|APPEND)\b)/g
// A raw mkdir in a file that imports node:fs. A vault folder is made only by the new-vault create
// owner (electron/vaultCreate.ts); folders inside a vault go through atomicWrite.ts
// ensureDirectoryInsideVault, which never makes the vault folder itself. A recursive mkdir
// anywhere else re-created a moved or deleted vault as an empty one (SE2). App-data folders are
// pinned until they move onto an owner.
const dirCreate = /\bmkdir(?:Sync)?\s*\(/g
const symlinkProbe = /\blstat(?:Sync)?\s*\(|\brealpath(?:Sync)?\s*\(|\bO_NOFOLLOW\b|\bfstatat\s*\(|\bisSymbolicLink\b|\b120000\b|\breadlink(?:Sync)?\s*\(|\bAT_SYMLINK_NOFOLLOW\b/g
// Source text holds a backslash followed by n inside the quote, which is the LF-only split.
const lineSplit = /\.split\(\s*['"]\\n['"]\s*\)|\.split\(\s*\/\\n\/[gimsuy]*\)|components\(separatedBy:\s*"\\n"|split\(separator:\s*"\\n"/g
// Choosing a Data Protection class or POSIX permissions (N6): the attribute keys, the class type
// and the Data.write protection options.
const fileProtection = /\.protectionKey|\.posixPermissions|\bFileProtectionType\b|\.completeFileProtection\w*/g
const keyedPromiseMap = /Map<\s*string\s*,\s*Promise/g
// N4 / R4c: a hand-written serial queue step: wait for the tail, swallow its failure, run the
// step (what item 45 left of `tail.then(step, step)`), or that `then` itself. A `void`-ed one only
// runs a cleanup once something settled; it is not a queue. Also the swallow-the-tail form
// (`queue = (async () => { try { await job } catch {} })()`), a wait on the tail whose failure is swallowed
// (`await tail.catch(() => undefined)` then the step) and a per-key tail read (`queues[key] ?? Promise.resolve()`).
// Y13 / R4c: a hand-rolled cache eviction (drop the Map's first key once it is full).
const handRolledEviction = /\.delete\(\s*\w+\.keys\(\)\.next\(\)\.value/g
const serialQueueStep = /(?<!void )\(async \(\) => \{\s*try \{\s*await [^\n]+(?:\n\s*)?\} catch \{\s*\}\s*return \w+\(\)|\.then\((\w+), \1\)|(?<!void )\(async \(\) => \{\s*try \{\s*await [\w.]+\s*\} catch \{\s*\}\s*\}\)\(\)|await [\w.]+\s*\.catch\(\(\) => undefined\)\s*(?:return \w+\(\)|try \{)|(?<!\w)\w+\[\w+\]\s*\?\?\s*Promise\.resolve\(\)/g
// Choosing an entitlements plist for a signed Mac binary (RL3): a `.entitlements` file name, a
// codesign `--entitlements` flag, or electron-builder's inherit/login-helper maps. A Package.swift
// resource list names its plist without signing with it.
const entitlementsChoice = /\.entitlements\b|['"]--entitlements['"]|\bentitlements(?:Inherit|LoginHelper)\b/g
const asciiOnlyFold = /\[\^a-z0-9/g
// STORE-4 / STORE-10: one reader of .poutine/sync/conflict-inbox.json per platform
// (src/domain/conflictInboxFile.ts, ConflictInboxFile in ConflictInbox.swift). A file that names the inbox
// and decodes JSON itself is a second parser.
const conflictInboxNamed = /conflict-inbox\.json|\bconflictInboxRelativePath\b|\bsyncSidecars\.conflictInbox\b|\bSyncSidecarPaths\.conflictInbox\b/u
const conflictInboxDecode = /\bJSON\.parse\(|\.decode\(\s*\[ConflictInboxEntry\]/u
// Only a decode whose own line, or the line before it, names the inbox: a file may parse other JSON too.
const conflictInboxParse = (text) => {
  const lines = splitLines(text)
  return lines.filter((line, index) => conflictInboxDecode.test(line) && (conflictInboxNamed.test(line) || conflictInboxNamed.test(lines[index - 1] ?? ''))).length
}
const textFold = /\.normalize\(\s*['"]NF|toLocale(?:Lower|Upper)Case\s*\(/g
// A dev or test seam read from the launch environment (SC1, V3, ST9). electron/devOnlyEnv.ts owns
// them and drops every one when packaged; a module handed an env object (main passes process.env,
// already stripped) is pinned.
const launchEnvSeamRead = /\bprocess\.env\[|\b(?:process\.)?env\.(?:ELECTRON_RENDERER_URL|POUTINE_[A-Z0-9_]+)\b|\benv\[browserClipPortEnvName\]/g
const loopbackLiteral = /(?:['"`])127\.0\.0\.1|['"`]::1['"`\]]|(?:['"`])localhost(?:['"`:]|$)/g
// A keyed send must not treat loopback as allowed. secretDestinations approves a bound origin or a known default port.
const providerKeyLoopback = /if\s*\(\s*isStrictLoopbackUrl\s*\([^)]*\)\s*\)\s*return\s+true/g
const pathContain = /\.(?:startsWith|hasPrefix)\(\s*(?:root|vaultPath|vaultRoot|trustedRoot)/g
const swiftToolchain = /swift-tools-version:\s*5\b|SWIFT_VERSION = 5\b/g
/** A `setTimeout` whose callback (first statements) calls a save, persist or write function. */
const timerDrivenSave = /(?:window\.)?setTimeout\(\s*(?:async\s*)?(?:\(\)\s*=>|function\b)[^;]{0,160}?\b\w*(?:[sS]ave|[pP]ersist|[wW]rite)\w*\s*\(/gu
// PV7: a vault log (`.poutine/logs/<day>.log`, runtime-debug.jsonl, agent-runs.jsonl) is deleted,
// rotated or trimmed only by the retention owner. Counted per line naming both.
const vaultLogName = /\.poutine\/logs|runtime-debug(?:\.\d+)?\.jsonl|agent-runs\.jsonl|\b(?:agentRunLogRelativePath|runtimeDebugLog\w*Path|vaultDayLogDirectory)\b/
const vaultLogPrune = /\b(?:unlink|unlinkSync|rm|rmSync|removePathSync|removeTreeSync|renamePath|renamePathSync|rename|renameSync|truncate|truncateSync|writeFileAtomic|writeFileAtomicSync)\s*\(/
const vaultLogPruneLines = (text) => splitLines(text).filter((line) => vaultLogName.test(line) && vaultLogPrune.test(line)).length
// AI9 / C5: a chat or embedding model id is written once, in src/config/onDeviceModelCatalog.json
// (its rows, roles and remote list). A quoted literal of any of those ids in app code is a copy.
function catalogModelIdLiteral() {
  const catalog = JSON.parse(readFileSync(join(repo, 'src/config/onDeviceModelCatalog.json'), 'utf8'))
  const ids = [
    ...catalog.models.filter((entry) => (entry.kind === 'llm' || entry.kind === 'embedding') && entry.runtime !== 'system').map((entry) => entry.id),
    ...catalog.remote.map((entry) => entry.model),
  ]
  return new RegExp(`(['"\`])(?:${[...new Set(ids)].map((id) => escapeRegExp(id)).join('|')})\\1`, 'g')
}
let modelIdLiteral
const limitsLiteral = /\b1048576\b|\b1_048_576\b|\b1024\s*\*\s*1024\b|\.slice\(\s*0\s*,\s*2000\s*\)/g
// One folder-copy owner. A second app:backupVault IPC or isVaultBackupCopiedPath outside
// that owner fails. A menu or command id (file.backupVault) is not a copy. backupVaultGitRepo
// and the progress event are not this: the word boundary stops them.
const copyFilteredTreeCall = /(?<!function )\bcopyFilteredTree\(/g
const repoWriteLockCall = /\bwithRepoWriteLock\(/g
const vaultBackupCopy = /\bapp:backupVault\b|\bisVaultBackupCopiedPath\b/g

/** Calls of flushAllWorkspaceGitCommits. The definition is the function backups receive, not a call. A zero-arg type (`name(): T`) is not a call. */
function vaultFlushDirectCalls(text) {
  const withoutDefinition = text.replace(/async function flushAllWorkspaceGitCommits\s*\(/g, 'async function vaultGitDrain(')
  return countMatches(withoutDefinition, /\bflushAllWorkspaceGitCommits\s*\([^)]*\)(?!\s*:)/g)
}
// Start a package's entry with process.execPath, not its bin shim (a `#!/usr/bin/env node`
// script): one fewer exec, and no PATH lookup. Shebang launches once sat
// launch-suspended ~5 s for one night (a one-off macOS stall); execPath launches avoided it.
const binShim = /node_modules\/\.bin\//g
// A whole-system `ps` that prints command= (every process's argv). Per-pid `-p` and per-group `-g` stay allowed.
const psWholeSystemCommand = /['"]-(?:axo|ax|A|eo)['"][^\n]{0,180}command=|(?:^|[^\w-])ps(?:\s+\S+){0,6}\s+-(?:axo|ax|A|eo)\b[^\n]{0,180}command=/g
// People are merged only when the user asks (FR69): mergePersonGroup runs inside the manual
// merge (src/domain/mergePeople.ts), and mergePeople only from the confirmed person merge
// orchestrator. A merge pass anywhere else (an unprompted auto-merge) fails. Definitions are not calls.
const personMerge = /(?<!function )\bmerge(?:PersonGroup|People)\s*\(/g
// D5: a chat's files are deleted only by the chat delete owner, which also decides (from the
// read model's object_refs only) which of the chat's attachments go with it.
// C6/R18: a file someone hands the app is read only by the intake owner, after its size and type checks.
const userFileRead = /\breadAs(?:DataURL|Text|ArrayBuffer|BinaryString)\s*\(|\bnew FileReader\b|\b\w*[Ff]ile\.arrayBuffer\(\)/g
// C7: the one extension <-> MIME table is src/domain/mediaTypes.ts; no second map or MIME-to-extension guesser.
const mediaTypeEntry = /'\.[a-z0-9]{2,5}'\s*:\s*'(?:image|audio|video|application|text)\/|\[\s*'\.?[a-z0-9]{2,5}'\s*,\s*'(?:image|audio|video|application|text)\/|\b(?:png|jpe?g|gif|webp|heic|heif|tiff?|bmp|svg|avif|pdf|docx?|xlsx?|pptx?|csv|eml|msg|mp3|m4a|wav|mp4|mov)\s*:\s*'(?:image|audio|video|application|text)\/|\b\w*ExtensionFromMime\b/g
const chatFilesDelete = /(?<!function )\bdeleteVaultChat\b/g
// Files copied or moved into a note's asset folder (a clone's or a merge's images, an adopted
// pasted image) go through one owner, src/app/noteAssetCopy.ts (FR81): a write, move or copy
// call in a file that names a note asset folder elsewhere fails.
const noteAssetFolder = /note\/assets\/|\bnoteAssetPath\s*\(/
const noteAssetWrite = /\b(?:writeBinaryFile|writeVaultFile|moveFile|moveVaultFile|copyFile(?:Sync)?)(?:\s*\?\.)?\s*\(/g
// PV10: a web search URL (an engine host's search path or a `?q=` query string) is built only by
// webSearchUrl in src/domain/browserAddress.ts. PV2: a node:sqlite file opened without secure_delete
// leaves deleted text in free pages.
const webSearchUrlLiteral = /duckduckgo\.com|google\.com\/search|bing\.com\/search|search\.brave\.com|[?&]q=\$\{|\/search\?q=/g
const sqliteOpenWithoutSecureDelete = /new DatabaseSync\(/g
// W1 sync-error-classifier: a regex literal tested against a sync failure's message to decide what
// kind of failure it is (a dropped connection, a pairing handshake failure). The class is the
// native `errorClass` code, read by src/app/syncErrors.ts; the renderer never classifies by text.
const syncErrorTextClassifier = /\/[^/\n]*(?:timed \??out|connection \(reset|socket is not connected|not connected|network is \(down|wrong pairing codes|pairing code expired|signed pairing|signed acceptance|pairing was rejected)[^/\n]*\/[a-z]*\.test\(/g
const nonceStore = /\breplayedNonce\b|BluetoothSyncNonceRecord|nonceStoreURL/g

// Y1 vault-format sync gate (VaultFormatGate.swift): a Swift merge entry that merges with libgit2
// (`func merge(repoPath:` whose body calls git_merge*) calls VaultFormatGate.checkMerge, and a
// function that dials a peer from its LAN advertisement (`setEndpoint(` on an `advertisement`)
// compares its `pv` with VaultFormatGate.lanProtocolRefusal first. Counts the functions that miss it.
const swiftFunctionHeader = /^ {2}(?:public |private |internal |fileprivate )?(?:static )?func ([^\n]*)\{/gm
const swiftFunctionCloser = /^ {2}\}/gm

/**
 * `[header, body]` of each two-space-indented Swift function: what
 * `/^ {2}(?:public |private |internal |fileprivate )?(?:static )?func ([^\n]*)\{([\s\S]*?)^ {2}\}/gm` captured, without
 * rescanning to the end of the file from every header when no closing line follows.
 */
export function* swiftFunctionBodies(text) {
  let from = 0
  for (;;) {
    swiftFunctionHeader.lastIndex = from
    const header = swiftFunctionHeader.exec(text)
    if (!header) return
    const bodyStart = header.index + header[0].length
    swiftFunctionCloser.lastIndex = bodyStart
    const closer = swiftFunctionCloser.exec(text)
    if (!closer) return
    yield [header[1], text.slice(bodyStart, closer.index)]
    from = closer.index + closer[0].length
  }
}
function vaultFormatGateMisses(text) {
  let misses = 0
  for (const [header, body] of swiftFunctionBodies(text)) {
    if (/^merge\(repoPath:/.test(header) && /\bgit_merge/.test(body) && !/VaultFormatGate\.checkMerge\(/.test(body)) misses += 1
    if (/\.setEndpoint\(/.test(body) && /\badvertisement\b/.test(body) && !/VaultFormatGate\.lanProtocolRefusal\(/.test(body)) misses += 1
  }
  return misses
}

// SY10: a relay round imports a fetched peer branch only after checking its head is signed by a
// device this one is paired with now. Counts the Swift functions that hand a branch to
// `applyFetchedPeerBranch(` without calling `verifyDeviceHead(` in the same body.
function relayImportsWithoutDeviceCheck(text) {
  let misses = 0
  for (const [header, body] of swiftFunctionBodies(text)) {
    if (/^applyFetchedPeerBranch\(/.test(header)) continue
    if (/\bapplyFetchedPeerBranch\(/.test(body) && !/\bverifyDeviceHead\(/.test(body)) misses += 1
  }
  return misses
}

// IN10: the vault-open path of each platform runs the vault-open format gate before it mounts.
const vaultOpenGates = [
  { start: "ipcMain.handle('vault:watch'", next: '\nipcMain.handle(', call: /\bopenVaultFormat\(/ },
  { start: "ipc.handle('vault:watch'", next: 'ipc.handle(', call: /\bopenVaultFormat\(/ },
  { start: '@objc func mountVault(', next: '\n  @objc func ', call: /\bMobileVaultFormatOpen\.open\(/ },
]
function vaultOpenGateMisses(text) {
  let misses = 0
  for (const { start, next, call } of vaultOpenGates) {
    const at = text.indexOf(start)
    if (at < 0) continue
    const end = text.indexOf(next, at + start.length)
    if (!call.test(text.slice(at, end < 0 ? undefined : end))) misses += 1
  }
  return misses
}

// TS/JS function bodies by name: a `function name(...) {` line (any indent, optionally export/async)
// up to the `}` line at the same indent. One-line functions are read to the end of their line.
const tsFunctionHeads = /^([ \t]*)(?:export )?(?:async )?function\*? (\w+)[^\n]*/gm
function tsFunctionBodies(text) {
  const bodies = []
  for (const match of text.matchAll(tsFunctionHeads)) {
    const [line, indent, name] = match
    const start = match.index + line.length
    if (/\}\s*$/.test(line) && line.includes('{')) {
      bodies.push({ name, body: line })
      continue
    }
    const close = text.slice(start).search(new RegExp(`\\n${indent}\\}`))
    bodies.push({ name, body: line + text.slice(start, close < 0 ? undefined : start + close) })
  }
  return bodies
}

// V2 / PV1: diagnostics never carry note text. An `excerpt` key in a diagnostics helper (a function
// whose name says diagnostic) or on the line of a diagnostics or logger call counts.
// W4: every Electron session and window goes through electron/browserSessionPolicy.ts. A session
// is created only as the argument of one of its installers, a window or view only with its web
// preferences inline, and a file that touches session.defaultSession installs the app policy on it.
const sessionCreate = /\bsession\.from(?:Partition|Path)\s*\(/g
const policedSessionCreate = /\binstall(?:App|Browser|FetchOnly)SessionPolicy\(\s*session\.from(?:Partition|Path)\s*\(/g
const windowCreate = /\bnew\s+(?:BrowserWindow|WebContentsView|BrowserView)\s*\(/g
const policyWebPreferences = /\bwebPreferences\s*:\s*(?:appWindowWebPreferences|browserViewWebPreferences)\s*\(/
function callArguments(text, openParen) {
  let depth = 0
  for (let index = openParen; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1
    else if (text[index] === ')' && (depth -= 1) === 0) return text.slice(openParen, index)
  }
  return text.slice(openParen)
}
function unpolicedSessions(text) {
  let misses = countMatches(text, sessionCreate) - countMatches(text, policedSessionCreate)
  windowCreate.lastIndex = 0
  for (const match of text.matchAll(windowCreate)) {
    if (!policyWebPreferences.test(callArguments(text, match.index + match[0].length - 1))) misses += 1
  }
  if (/\bsession\.defaultSession\b/.test(text) && !/\binstallAppSessionPolicy\(\s*session\.defaultSession\b/.test(text)) misses += 1
  return misses
}
const diagnosticLogCall = /\b(?:recordRuntimeDiagnostic|recordRuntimeBreadcrumb|poutine\w*Logger\.\w+|log(?:Runtime|Electron)Error)\s*\(/
const excerptKey = /\bexcerpt\s*:/g
function diagnosticExcerptKeys(text) {
  const inHelpers = tsFunctionBodies(text)
    .filter(({ name }) => /diagnostic/i.test(name))
    .reduce((sum, { body }) => sum + countMatches(body, excerptKey), 0)
  const inCalls = markdownTextLines(text).filter((line) => diagnosticLogCall.test(line)).reduce((sum, line) => sum + countMatches(line, excerptKey), 0)
  return inHelpers + inCalls
}
// D1e: a copied element probe truncates className inline. describeElement owns that.
const elementDiagnosticProbe = /\bclassName\s*\.\s*slice\s*\(/g
// D1f: the Learn viz figure shell is VizFrame. A second learn-viz-root … learn-viz-figure is a copy.
const vizFigureShell = /learn-viz-root[^"'`\n]{0,120}learn-viz-figure/g
// A write whose target (first argument) names a diagnostics export.
const diagnosticExportWrite = /\bwrite(?=\w*File)\w*\s*\((?:(?:(?![dD]iagnostic)[^,()])*[dD]iagnostic[^,()]*[eE]xport|(?:(?![eE]xport)[^,()])*[eE]xport[^,()]*[dD]iagnostic|\s*join\([^)]*['"]diagnostics['"]\s*,\s*['"][^'"]*export)/g
// SE8: read-unavailable copy (a string saying "read model is unavailable", or a vault index state) is defined only in readFailures.ts.
const readUnavailableCopy = /^(?![ \t]*(?:\/\/|\/\*|\*)).*?['"`][^'"`\n]*?(?:read model is unavailable|SQLite index|(?:vault|workspace|search) index (?:is unavailable|couldn't answer|is being (?:re)?built|is not ready|not ready))/gimu
// PF3: a `?` per value for an SQL list outside sqlInList.ts; an id list that grows with the vault goes through sqlInList.
const sqlPlaceholderList = /\.map\(\(\) => ['"]\?['"]\)/gu
// CW4: a result's `reason:` / `message:` / `error:` taken straight from a caught error's message (`error instanceof Error ? error.message : …`).
// J2 / AI2: a provider response body thrown or shown as it is (raw JSON on screen). Model
// provider code maps every non-OK body through providerErrorCause (src/domain/errorText/model.ts).
const rawProviderBody = /\bnew Error\(\s*await\s+[\w.]+\.text\(\)|\bawait\s+\w*[rR]esponse\.text\(\)\s*\|\|/gu
// X6: an app error whose message is a raw error text. The entry owner builds it (vaultWriteErrorEntry,
// vaultWriteFailureEntry, appErrorEntry), so a vault write gets the clear errno copy and IN1 holds.
const rawAppErrorEntry = /showAppError\(\{[^\n]*?\bmessage:\s*(?:errorMessage(?:Or)?\(|String\(\w+|\w+(?:\.\w+)*\.message\b|\w+ instanceof Error)/gu
// X6: app errors are notices, each published on its own (showAppError). A shared error list that
// producers replace (`setVaultErrors`, `vaultErrors`) let a later error close an earlier one's notice.
const appErrorList = /\b(?:setVaultErrors|vaultErrors)\b/gu
const errorMessagePassthrough = /\b(?:reason|message|error)\??:\s*\w+ instanceof Error \? \w+\.message\b/gu

// Z7: a restore or rollback puts old text back only over what it last saw (a conditional write,
// `writeVaultTextIfUnchanged`), never with a plain queued write that overwrites a newer save.
function unconditionalRollbackWrites(text) {
  return tsFunctionBodies(text)
    .filter(({ name }) => /^(?:restore|rollback)/i.test(name))
    .reduce((sum, { body }) => sum + countMatches(body, /\bqueueVaultTextWrite\s*\(/g), 0)
}

/** True when only whitespace, at least one character of it, separates `function` from `index`. */
function followsFunctionKeyword(text, index) {
  let start = index
  while (start > 0 && /\s/u.test(text[start - 1])) start -= 1
  return start < index && text.slice(Math.max(0, start - 8), start) === 'function'
}

// SY3: a restore checks HEAD out over the vault (`finishRestoreCheckout`) only from a function
// that first moved the files the backup does not hold aside (`moveRestoreLeftovers`), or that
// finishes an interrupted restore's checkout (`recoverInterruptedGitDirSwap`); a checkout with
// neither before it writes over an untracked file at a path the backup holds. The scan runs from
// the nearest function head before the call.
function restoreCheckoutsWithoutLeftoversMoved(text) {
  let hits = 0
  for (const call of text.matchAll(/\bfinishRestoreCheckout\s*\(/g)) {
    if (followsFunctionKeyword(text, call.index)) continue
    const before = text.slice(0, call.index)
    const heads = [...before.matchAll(/\bfunction\s+\w+\s*\(/g)]
    const scope = before.slice(heads.at(-1)?.index ?? 0)
    if (!/\b(?:moveRestoreLeftovers|recoverInterruptedGitDirSwap)\s*\(/.test(scope)) hits += 1
  }
  return hits
}

/** The index of the first newline that only whitespace separates from a `})`, or -1. */
function indexOfClosingDeps(text) {
  for (let close = text.indexOf('})'); close >= 0; close = text.indexOf('})', close + 1)) {
    let start = close
    while (start > 0 && /\s/u.test(text[start - 1])) start -= 1
    for (let at = start; at < close; at++) if (text[at] === '\n') return at
  }
  return -1
}

// SJ4: every object mutation coordinator checks a new parent against the vault's ancestry, so no
// writer (panel, chat tool, sandbox, background port) saves a parent cycle. A construction whose
// deps (up to the closing `})`) do not pass `ancestorIdsOf` counts.
function coordinatorsWithoutParentCheck(text) {
  let hits = 0
  for (const call of text.matchAll(/\bcreateObjectMutationCoordinator\(\s*\{/g)) {
    const rest = text.slice(call.index)
    const end = indexOfClosingDeps(rest)
    if (!/\bancestorIdsOf\s*:/.test(end < 0 ? rest : rest.slice(0, end))) hits += 1
  }
  return hits
}

// SY4: one "what is tracked" policy, shared/vault-git-exclusions.json through vaultGitExclusions.ts
// (TS) and VaultGitignore.generated.swift. A committer that also filters by extension or by a
// dot segment (`extname(`, `startsWith('.')`, `hasPrefix(".")`) is a second policy: counted in the
// TS committers and inside Swift `stageAllVaultFiles` bodies.
const trackedPathFilter = /\bextname\s*\(|\.startsWith\(\s*['"]\.['"]\s*\)|\.hasPrefix\(\s*"\."\s*\)/g
const vaultCommitterFiles = new Set(['electron/workspaceGit.ts', 'electron/vaultWriteQueue.ts'])
function vaultCommitPathFilters(text, rel) {
  if (!rel.endsWith('.swift')) return countMatches(text, trackedPathFilter)
  let hits = 0
  for (const [header, body] of swiftFunctionBodies(text)) {
    if (/^stageAllVaultFiles\(/.test(header)) hits += countMatches(body, trackedPathFilter)
  }
  return hits
}

// SY8: an archive extract is "verified" only after zlib checked the gzip CRC before tar ran
// (verifyArchiveIntegrity) and git fsck checked the extracted history (verifyExtractedGitHistory).
function extractsWithoutIntegrity(text) {
  return tsFunctionBodies(text)
    .filter(({ name }) => /^extract\w*GitRepoArchive$/u.test(name))
    .filter(({ body }) => !/\bverifyArchiveIntegrity\s*\(/u.test(body) || !/\bverifyExtractedGitHistory\s*\(/u.test(body))
    .length
}

// VF1: one TOML scalar encoder (tomlBasicString in src/domain/tomlReader.ts). A `toml*` function
// that encodes with JSON.stringify is a second encoder (it does not escape DEL).
function extraTomlEncoders(text) {
  return tsFunctionBodies(text).filter(({ name, body }) => /^toml/i.test(name) && /\bJSON\.stringify\s*\(/.test(body)).length
}

// BL-PROVIDER: one chat provider contract and one chat stream event (src/services/chatProvider.ts). An
// interface or type named for a chat provider, or for a chat/LLM/model stream event, chunk or delta, anywhere
// else is a second provider interface or a second stream event type.
const chatContractName = String.raw`\w*(?:ChatProvider|Chat(?:Stream|Reply)(?:Event|Chunk|Delta)|Llm(?:Stream|Reply)(?:Event|Chunk|Delta)|Model(?:Stream|Reply)(?:Event|Chunk|Delta))\w*`
const chatContractDeclaration = new RegExp(String.raw`^[ \t]*(?:export\s+)?(?:declare\s+)?(?:interface\s+${chatContractName}\b|type\s+${chatContractName}\b\s*(?:<[^=]*>)?\s*=)`, 'gm')

// CH8: renderer paths join and split through the one path helper (src/domain/vaultPathIdentity.ts:
// joinVaultPath, pathBaseName, pathParentDir). A `${root}/${rel}` template, or a base name by
// `.split('/').pop()` / `.at(-1)` or a `.lastIndexOf('/')` on a path-named value, anywhere else is a string path join.
const stringPathJoin = /\$\{[\w.]*(?:[rR]oot|vaultPath|[dD]ir|[fF]older|[pP]ath)(?:\.replace\([^)]*\))?\}\/\$\{|\b\w*(?:[pP]ath|[rR]elative)\.(?:split\(\s*['"]\/['"]\s*\)(?:\.filter\(Boolean\))?\.(?:pop\(\)|at\(-1\))|lastIndexOf\(\s*['"]\/['"]\s*\))/g
const isRendererSource = (rel) => rel.startsWith('src/') && !rel.startsWith('src/test/') && !rel.startsWith('src/tests/') && !/\.test\.[cm]?[jt]sx?$/.test(rel)

// ST1: a renderer settings write names only the keys it changed and changes a map setting by
// entry, so it goes through the settings patch owner (src/services/appSettingsPatch.ts); the iOS
// platform API implements the two ops.
const appSettingsWriteCall = /(?<![\w$])writeAppSettings(?:Entries)?\s*(?:\?\.)?\(/gu

// CH2: one seeded PRNG (src/domain/seededRandom.ts); a mulberry32 step anywhere else is a copy.
const mulberryStep = /0x6d2b79f5/giu

// Components (COMPONENTS SPEC CMP1): only electron/components/ downloads a lock artifact, extracts an
// archive, runs pip offline or builds a Hugging Face resolve/ URL; no production code anywhere runs
// docker or colima. Electron and src production code only.
const isComponentOwnerPath = (rel) => rel.startsWith('electron/components/')
const isAppProdPath = (rel) => rel.startsWith('electron/') || rel.startsWith('src/')
// An Ollama embedding request: the client helper or the raw /api/embed endpoint.
const ollamaEmbedCall = /\bembedOllamaTexts\s*\(|\/api\/embed\b/g
const componentInstall = /['"`](?:\/usr\/bin\/)?tar['"`]\s*,\s*\[\s*['"`]-[a-zA-Z]*x|['"`](?:\/usr\/bin\/)?unzip['"`]|['"`]pip['"`]\s*,\s*['"`]install['"`]|['"`]--no-index['"`]|['"`][^'"`\n]*\/resolve\/|\bfetch\w*\s*\(\s*(?:artifact|wheel|lockArtifact)\w*\.url\b/g
const containerRun = /\b(?:spawn|spawnSync|execFile|execFileSync|execSync|exec|runCommand)\s*\(\s*['"`](?:[\w./-]*\/)?(?:docker|colima)['"`]/g
// The Ollama model API that downloads or creates models; /api/delete and /api/tags are not this.
const ollamaModelFetch = /['"`][^'"`\n]*\/api\/(?:pull|blobs|create)\b/g
// Decision 8: Ollama stays on 127.0.0.1. Rebinding it (OLLAMA_HOST/OLLAMA_ORIGINS) or opening a
// listener in code that serves Ollama is how it would reach the network; only the sealed,
// pairing-authenticated LAN relay may carry it off this device.
const ollamaRebind = /\bOLLAMA_(?:HOST|ORIGINS)\b/g
const socketListener = /\bNWListener\(|\bcreateServer\(|\.listen\(\s*(?:\d|['"`]|\{|port\b)/g
const ollamaMention = /ollama/i
// Public registry hosts named in a string: only componentSources.ts decides where bytes come from.
// CMP2: a renderer that installs, removes, verifies or cancels a component, or saves or tests a download source.
const componentPaneAction = /\b(?:componentsInstall|componentsRemove|componentsVerify|componentsCancel(?:All)?|componentSourceSave|componentSourceTest)(?:\s*\?\.)?\s*\(/g
const registryHosts = /(?<=['"`]|\/\/|@)(?:[\w-]+\.)*(?:registry\.npmjs\.org|pypi\.org|files\.pythonhosted\.org|huggingface\.co|hf\.co|objects\.githubusercontent\.com|ghcr\.io|docker\.io|registry-1\.docker\.io|cgr\.dev|registry\.ollama\.ai)\b|github\.com\/[\w.-]+\/[\w.-]+\/releases/g

// W16 / A11-12: the motion owners (src/styles/motion.css, src/components/motionHooks.ts).
const withCss = new Set([...extensions, '.css'])
const reducedMotionQuery = /@media[^{]*prefers-reduced-motion|matchMedia\(\s*['"`][^'"`]*prefers-reduced-motion/g
const smoothScroll = /\bbehavior\s*:\s*['"`]?smooth\b/g
// Y11: a test skips only through the skip policy (src/test/skipPolicy.ts, TestSkip.swift), where a
// skip reason under CI is a failure, so nothing skips silently in CI.
const rawTestSkip = /\b(?:describe|it|test|suite)\.(?:skip|skipIf|runIf)\b|\bctx\.skip\s*\(|\bXCTSkip(?:If|Unless)?\s*\(/g
// The Capacitor haptics plugin. A package path (Package.swift) is not an import.
// R25 (#15): the dictation readout module; a static, dynamic or re-export import of it.
const dictationActionImport = /(?:import\s*\(\s*|from\s+)['"](?:\.{1,2}\/)+(?:components\/)?DictationAction['"]/g
const smolTomlImport = /(?:import\s*\(\s*|from\s+|import\s+)['"]smol-toml['"]/g
const capacitorHapticsImport = /(?:import\s*\(\s*|from\s+|import\s+)['"]@capacitor\/haptics['"]/g
// A4: a poutine-view renderer links and opens only through the view-cell owner.
// D4d: a render component that parses markdown by hand: a heading regex on a line (`/^#{1,6}`,
// `/^(#+)`, `/^\s*#`) or the plain-text heading guess (`/^[A-Z][A-Za-z ]+$/`).
const handRolledMarkdownRender = /\/\^(?:\\s\*)?\(?#(?:\{1,\d\}|\+)|\/\^\[A-Z\]\[A-Za-z ?\][+*]\$\//g
const viewCellLinkBypass = /new-group|poutine:\/\/object|\bopenObjectReference\b|\bopenPanel\b/g
// A5: a raw field key, kind, group key or cell value drawn as text (not an attribute such as `key=`).
const viewCellRawText = /(?<![=$])\{(?:column|rollup\.field|rollup\.sum|group\.key|(?:parsed\.)?spec\.kind)\}|\$\{(?:rollup\.field|rollup\.sum|group\.key|(?:parsed\.)?spec\.kind)\}|[?:] (?:column|rollup\.field|group\.key)\}|\bpoutineViewCellText\(/g
// AI11: chat, MCP, and the sandbox share executeChatTool. Prompt context may call the query tools.
// A catalog read helper, or a query-tool call inside an executor surface, is a second executor.
const chatToolQueryCall = /\.query(?:Task|Note|Person|Project|Transcript|Chat|Day|BrowserHistory)Tool\(/g
const catalogReadHelperCall = /(?<!function )(?:chatToolListRequest|chatToolSearchCounts|formatChatToolRead)\(/g
const catalogExecutorSurfaces = new Set([
  'src/services/sandboxBridge.ts',
  'electron/codingAgentMcp.ts',
  'src/services/anthropicWorkspaceTools.ts',
  'src/services/codingAgentTools.ts',
])
// C15: response.body.getReader() lives in src/domain/streamReaders.ts.
const responseBodyReader = /\.getReader\s*\(/g
// X3: a prompt tag whose body is an interpolated JSON.stringify, or a triple-quote fence around vault text.
const promptUntrustedInterpolation = /<\$\{[A-Za-z0-9_]+\}>\\n\$\{JSON\.stringify\(|^[\t ]*['"]"""['"],?\s*$/gm

/**
 * UI-3: panel actions sit in the shared header. A corner reserve, the old overflow
 * anchor, or the chat action cluster floats them over content. The native anchor
 * may be position:fixed and the web phone title row may be position:sticky (both
 * are the shared header). The desktop row stays in flow.
 */
function floatingPanelActionHits(css, rel) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  let hits = countMatches(text, /(?<![\w-])\.panel-overflow-anchor\b/g)
    + countMatches(text, /\.chat-panel-action-cluster(?:-phone)?\b/g)
    + countMatches(text, /--panel-overflow-anchor-reserve\b/g)
    // R26d: the corner header's reserve is read only by the panels.css rules for the first row.
    + (rel === 'src/styles/panels.css' ? 0 : countMatches(text, /--panel-header-reserve\b/g))
  const stack = []
  let start = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '{') {
      stack.push({ prelude: text.slice(start, index).trim(), bodyStart: index + 1 })
      start = index + 1
    } else if (char === '}') {
      const frame = stack.pop()
      if (frame && frame.prelude && !frame.prelude.startsWith('@')) hits += floatingPanelPositionHits(frame.prelude, text.slice(frame.bodyStart, index))
      start = index + 1
    }
  }
  return hits
}

function selectorSubjects(selector) {
  return selector.split(',').map((part) => {
    const chunks = part.trim().split(/\s+|>+|~|\+/).map((chunk) => chunk.trim()).filter(Boolean)
    return (chunks.at(-1) ?? '').match(/\.[\w-]+/g) ?? []
  })
}

function floatingPanelPositionHits(selector, body) {
  const positions = body.match(/position\s*:\s*(absolute|fixed|sticky)\b/g)
  if (!positions) return 0
  let hits = 0
  for (const classes of selectorSubjects(selector)) {
    const fixed = positions.every((item) => item.includes('fixed'))
    const sticky = positions.every((item) => item.includes('sticky'))
    if (classes.includes('.native-panel-overflow-anchor')) {
      if (!fixed) hits += positions.length
      continue
    }
    if (classes.includes('.phone-title-row')) {
      if (!sticky) hits += positions.length
      continue
    }
    if (classes.some((name) => name.startsWith('.shared-panel-header')) || classes.includes('.linked-object-toggle')) hits += positions.length
  }
  return hits
}

// UI-2 / X#14. Each name is declared in one file. Generated bundles are not scanned.
const sharedHelperOwners = {
  clamp: 'src/domain/clamp.ts',
  pad2: 'src/domain/dateKeys.ts',
  slashPath: 'src/domain/vaultPathIdentity.ts',
  levenshteinDistance: 'src/domain/editDistance.ts',
  bytesToBase64: 'src/platform/base64Bytes.ts',
  deepEqual: 'src/domain/deepEqual.ts',
  createExternalStore: 'src/domain/externalStore.ts',
  createChangeSignal: 'src/domain/externalStore.ts',
  isTextEntryElement: 'src/platform/mobileKeyboardInsets.ts',
  textFromMessageContent: 'src/domain/chatSearch.ts',
  isPlaceholderChatTitle: 'src/components/assistantChatChromeModel.ts',
  // R4c / X#12: the type guards and the abort and errno readers.
  isRecord: 'src/domain/unknownText.ts',
  isPlainRecord: 'src/domain/unknownText.ts',
  isStringArray: 'src/domain/unknownText.ts',
  isFiniteNumber: 'src/domain/unknownText.ts',
  isAbortError: 'src/domain/errors.ts',
  errnoCode: 'src/domain/errors.ts',
  uniqueSorted: 'src/domain/uniqueSorted.ts',
  stringValue: 'src/domain/unknownText.ts',
  escapeRegExp: 'src/domain/regExpEscape.ts',
  base64ToBytes: 'src/platform/base64Bytes.ts',
  bytesToHex: 'src/domain/bytesToHex.ts',
  stableJsonValue: 'src/domain/stableJson.ts',
}
// A `const name = (...) =>` is a declaration too. isPlainRecord is isRecord under another name, so it has no home.
const sharedHelperDeclaration = new RegExp(`\\b(?:function|const|let|var)\\s+(${Object.keys(sharedHelperOwners).join('|')})\\b`, 'g')

// The same helpers written inline. Electron and src may import the owners; scripts and Swift cannot, so they are not scanned.
const sharedHelperInlineForms = [
  // slashPath
  /\.split\('\\\\'\)\.join\('\/'\)|\.replaceAll\('\\\\', '\/'\)|\.replace\(\/\\\\\/gu?, '\/'\)/g,
  // pad2
  /(?<![\w$.])String\([^()]*(?:\([^()]*\)[^()]*)*\)\.padStart\(2, '0'\)/g,
  // bytesToHex
  /\.toString\(16\)\.padStart\(2, '0'\)/g,
  // errnoCode
  /as NodeJS\.ErrnoException\)\??\.code\b/g,
  // escapeRegExp
  /\[\.\*\+\?\^\$\{\}\(\)\|\[\\\]\\\\\]/g,
  // uniqueSorted
  /\[\.\.\.new Set\([^\n]*\)\]\.sort\(compareCodePoints\)/g,
]

function inlineSharedHelperForms(text) {
  const code = codeWithoutComments(text)
  return sharedHelperInlineForms.reduce((sum, form) => sum + countMatches(code, form), 0)
}

function extraSharedHelperDeclarations(text, rel) {
  sharedHelperDeclaration.lastIndex = 0
  const seen = new Map()
  let extra = 0
  for (const match of text.matchAll(sharedHelperDeclaration)) {
    const name = match[1]
    if (sharedHelperOwners[name] !== rel || name === 'isPlainRecord') {
      extra += 1
      continue
    }
    const count = (seen.get(name) ?? 0) + 1
    seen.set(name, count)
    if (count > 1) extra += 1
  }
  return extra
}

export const concernChecks = [
  {
    id: 'applet-token',
    tests: true,
    // History docs may keep the word; check-doc-links bans it in the other docs. The frozen ratchet
    // file, the concern allowlist (its id is this word), the doc check and the deletion scripts name it on purpose.
    paths: (rel) => !rel.startsWith('docs/')
      && rel !== 'src/tests/principleRatchets.test.ts'
      && rel !== 'scripts/check-doc-links.mjs'
      && rel !== 'scripts/check-doc-links.test.mjs'
      && rel !== 'config/concern-owner-allowlist.json'
      && rel !== 'scripts/dev/codemods/delete-r4b-kind.mjs'
      && rel !== 'scripts/dev/codemods/strip-r4b-callsites.mjs',
    extraRoots: ['tests', 'shared', 'config', 'kinds', 'tasks'],
    extensions: new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.swift', '.py', '.json', '.yaml', '.yml', '.md', '.html', '.toml', '.css', '.snap']),
    count: (text) => countMatches(text, /\bapplets?\b/giu),
  },
  {
    id: 'move-checked-to-bottom',
    tests: true,
    // The deletion script names the old menu on purpose. tests/ holds the mobile menu spec.
    paths: (rel) => rel !== 'scripts/dev/codemods/strip-r4b-callsites.mjs'
      && rel !== 'scripts/dev/codemods/delete-r4b-kind.mjs',
    extraRoots: ['tests'],
    count: (text) => countMatches(text, /Move checked items to bottom|moveCheckedChecklistItemsToBottom/gu),
  },
  {
    id: 'ci-no-silent-skip',
    tests: true,
    owners: new Set(['src/test/skipPolicy.ts', 'swift/PoutineGitCore/Sources/PoutineTestSkip/TestSkip.swift', 'ios/App/App/AppUITests/AccessibilityAuditSupport.swift']),
    count: (text) => countMatches(text, rawTestSkip),
  },
  {
    id: 'child-process',
    // IN6: the process supervisor starts the long-lived children (supervised-spawn-owner below).
    // electron/platform/cloneFiles.ts is the one macOS file-clone call, a lean file plain node loads (the audio build).
    owners: new Set(['electron/processSupervisor.ts', 'electron/platform/cloneFiles.ts', 'electron/taskkillTree.ts', 'sandbox/poutine_sandbox_agent/linux_supervisor.py']),
    paths: (rel) => !isScriptPath(rel) && !rel.startsWith('src/test/'),
    count: (text) => countMatches(text, childProcess),
  },
  {
    id: 'child-process-script',
    // The one process-start concern counted inside scripts/ (scriptHitCounts); a script ends a child through scripts/lib/runWithTimeout.mjs.
    // scripts/heavy_run.py is the Windows queue runner: heavy-run.sh's Python twin, with its own job-object kill.
    owners: new Set(['scripts/heavy_run.py']),
    countsScripts: true,
    paths: isScriptPath,
    count: (text) => countMatches(text, childProcess),
  },
  {
    id: 'git-argv-path-spread',
    paths: (rel) => rel.startsWith('electron/') || rel.startsWith('src/'),
    count: (text) => countMatches(text, gitArgvPathSpread),
  },
  {
    id: 'child-chunk-decode',
    paths: (rel) => rel.startsWith('electron/') && !rel.includes('/testFixtures/'),
    count: (text) => countMatches(text, chunkDecode),
  },
  {
    id: 'fetch-timeout',
    owners: new Set(['src/domain/fetchTimeout.ts']),
    paths: (rel) => (rel.startsWith('electron/') && !rel.includes('/testFixtures/')) || rel.startsWith('src/services/'),
    count: (text) => countMatches(text, bareFetch),
  },
  {
    id: 'hand-rolled-abort',
    owners: new Set(['electron/appShutdown.ts', 'src/domain/fetchTimeout.ts']),
    paths: (rel) => (rel.startsWith('electron/') && !rel.includes('/testFixtures/')) || rel.startsWith('src/services/') || rel.startsWith('src/domain/'),
    count: (text) => countMatches(text, handRolledAbort),
  },
  {
    id: 'backoff-owner',
    owners: new Set(['src/domain/backoff.ts']),
    // Includes test helpers. A numeric power is not a wait (see backoffArithmetic).
    paths: (rel) => rel.startsWith('electron/') || rel.startsWith('src/'),
    count: (text) => countMatches(text, backoffArithmetic),
  },
  {
    id: 'http-client-owner',
    owners: new Set(['src/domain/httpClient.ts', 'src/domain/httpRetry.ts', 'src/domain/backoff.ts', 'src/services/trackerMirror/trackerHttp.ts']),
    paths: (rel) => (rel.startsWith('electron/') && !rel.includes('/testFixtures/')) || rel.startsWith('src/'),
    count: (text) => countMatches(text, handRolledHttpClient),
  },
  {
    id: 'supervised-spawn-owner',
    owners: supervisedSpawnOwners,
    // The idle rule also applies inside the owner: a model-server spawn there still passes idleTimeoutMs.
    scanOwners: true,
    paths: (rel) => rel.startsWith('electron/') && !rel.includes('/testFixtures/'),
    count: (text, rel) => (supervisedSpawnOwners.has(rel) ? 0 : countMatches(text, directSpawn)) + modelServerSpawnsMissingIdle(text),
  },
  {
    id: 'process-signal',
    // IN6: the supervisor kills the process group a crashed run left behind.
    // The Python sidecar cannot call the TypeScript owner: its Linux run supervision owns signals there.
    owners: new Set(['electron/processSupervisor.ts', 'sandbox/poutine_sandbox_agent/linux_supervisor.py']),
    paths: notDevToolOrTestSupport,
    count: (text) => countMatches(text, processSignal),
  },
  {
    id: 'secret-on-argv',
    count: (text) => countMatches(text, secretArgv),
  },
  {
    id: 'approval-sentinel',
    // The preview snapshot's NUL marker. A second copy is another sentinel.
    owners: new Set(['src/domain/chatToolApproval.ts']),
    count: (text) => countMatches(text, approvalSentinel),
  },
  {
    id: 'atomic-write',
    // The writer itself: hits here are the owner, not a second copy.
    owners: new Set([
      'electron/atomicWrite.ts',
      'swift/PoutineSyncCore/Sources/PoutineVaultPathPosix/PosixVaultPathFiles.swift',
    ]),
    paths: notDevTool,
    count: (text) => (modeOrTemp.test(text) ? countMatches(text, atomicWrite) : 0),
  },
  {
    id: 'vault-fs-raw',
    paths: notDevToolOrTestSupport,
    owners: new Set(['electron/atomicWrite.ts']),
    count: (text) => (nodeFsImport.test(text) ? countMatches(text, vaultFsRaw) : 0),
  },
  {
    id: 'dir-create',
    paths: notDevToolOrTestSupport,
    owners: new Set(['electron/atomicWrite.ts', 'electron/vaultCreate.ts']),
    count: (text) => (nodeFsImport.test(text) ? countMatches(text, dirCreate) : 0),
  },
  {
    id: 'symlink-probe',
    // The platform vault-path files publish the no-follow calls, the same split as atomic-write.
    owners: new Set([
      'swift/PoutineSyncCore/Sources/PoutineVaultPathPosix/PosixVaultPathFiles.swift',
    ]),
    paths: notDevTool,
    count: (text) => countMatches(text, symlinkProbe),
  },
  {
    id: 'web-search-url',
    owners: new Set(['src/domain/browserAddress.ts']),
    count: (text) => countMatches(text, webSearchUrlLiteral),
  },
  {
    id: 'sqlite-open-without-secure-delete',
    paths: isAppProdPath,
    count: (text) => (/secure_delete/.test(text) ? 0 : countMatches(text, sqliteOpenWithoutSecureDelete)),
  },
  {
    id: 'sync-error-classifier',
    owners: new Set(),
    count: (text, rel) => (/^(?:src|electron)\//u.test(rel) ? countMatches(text, syncErrorTextClassifier) : 0),
  },
  {
    id: 'nonce-store',
    // The protocol case lives with the transport errors. Callers throw rejectedReplay(); the store records nonces.
    owners: new Set([
      'swift/PoutineSyncCore/Sources/PoutineSyncCore/SyncNonceStore.swift',
      'swift/PoutineSyncCore/Sources/PoutineSyncCore/BluetoothTransportSupport.swift',
    ]),
    count: (text) => countMatches(text, nonceStore),
  },
  {
    id: 'line-split',
    owners: new Set([
      'src/domain/markdownLineEndings.ts',
      'swift/PoutineSyncCore/Sources/PoutineSyncCore/VaultText.swift',
      'scripts/lib/splitLines.mjs',
      'scripts/run/runlib.py',
    ]),
    count: (text) => countMatches(text, lineSplit),
  },
  {
    id: 'file-protection',
    owners: new Set(['swift/PoutineFileProtection/Sources/PoutineFileProtection/VaultFileProtection.swift']),
    count: (text) => countMatches(text, fileProtection),
  },
  {
    id: 'keyed-promise-map',
    owners: new Set(['src/domain/keyedSerial.ts']),
    count: (text) => countMatches(text, keyedPromiseMap),
  },
  {
    // X4: search ranking has one owner. A bm25( rank or a query split on whitespace into lowercase
    // terms outside it is a second ranker; rank through rankSearchMatches / wordRankQuery instead.
    id: 'search-query-owner',
    owners: new Set(['src/services/readModel/searchQuery.ts', 'src/services/readModel/searchWords.ts']),
    paths: (rel) => /^(?:electron|src)\//u.test(rel),
    count: (text) => countMatches(text, searchRanker),
  },
  {
    // R9b / N10: one object picker. Pickers run their search and keys through
    // src/components/objectPicker.ts, take their size by name from src/domain/objectPickerSizes.ts
    // and render rows through ResultList (or DynamicPickerInput's ReferencePicker rows).
    id: 'object-picker-owner',
    owners: new Set(['src/components/objectPicker.ts', 'src/domain/objectPickerSizes.ts', 'src/components/ResultList.tsx', 'src/components/DynamicPickerInput.tsx']),
    paths: isAppProdPath,
    count: (text) => countMatches(codeWithoutComments(text), handBuiltPicker),
  },
  {
    // B6 / UI-5: every combobox takes its keys and aria-activedescendant from useComboboxKeys.
    id: 'combobox-keys-owner',
    owners: new Set(['src/components/comboboxKeys.ts']),
    paths: isAppProdPath,
    count: handBuiltComboboxKeys,
  },
  {
    // N4 / R4c: one serial queue. A step after a tail goes through serialChain or serialByKey.
    id: 'serial-queue-owner',
    owners: new Set(['src/domain/keyedSerial.ts']),
    paths: (rel) => rel.startsWith('electron/') || rel.startsWith('src/') || rel.startsWith('shared/'),
    count: (text) => countMatches(codeWithoutComments(text), serialQueueStep),
  },
  {
    // Y13 / R4c: a cache with a size bound evicts through boundedCache (least recently used).
    id: 'bounded-cache-owner',
    owners: new Set(['src/domain/boundedCache.ts']),
    paths: (rel) => rel.startsWith('electron/') || rel.startsWith('src/') || rel.startsWith('shared/'),
    count: (text) => countMatches(codeWithoutComments(text), handRolledEviction),
  },
  {
    id: 'conflict-inbox-parse',
    owners: new Set(['src/domain/conflictInboxFile.ts', 'swift/PoutineSyncCore/Sources/PoutineSyncCore/ConflictInbox.swift']),
    paths: (rel) => !isTestPath(rel) && !rel.startsWith('src/test/') && /^(?:electron|src|swift|ios|mac)\//u.test(rel),
    count: (text) => conflictInboxParse(codeWithoutComments(text)),
  },
  {
    id: 'text-fold',
    owners: new Set(['src/domain/textFold.ts']),
    count: (text) => countMatches(text, textFold),
  },
  {
    // L10N-2: an ASCII-only character class drops every non-Latin name ("東京" folds to ""). Ids and
    // id parts fold through asciiIdPart (src/domain/ids.ts), matching through foldSearch (textFold.ts).
    // App code only: scripts turn repository and fixture names into ASCII ids, never a user's name.
    id: 'ascii-only-fold',
    owners: new Set(['src/domain/ids.ts', 'src/domain/textFold.ts']),
    paths: (rel) => /^(?:electron|src|ios|mac|swift)\//u.test(rel),
    count: (text) => countMatches(text, asciiOnlyFold),
  },
  {
    // V9/D2: only the reachability owners read the OS network signal (the web view's online flag,
    // Electron's online check, an NWPathMonitor) and only the HTTP error text owner words a failed connection
    // ("Unable to connect ..."). Comments do not count.
    id: 'network-error-owner',
    owners: new Set([
      'src/domain/networkReachability.ts',
      'src/platform/networkReachabilityFeed.ts',
      'src/domain/errorText/http.ts',
      'electron/networkReachability.ts',
      'swift/PoutineSyncCore/Sources/PoutineLanApple/NetworkReachability.swift',
    ]),
    paths: (rel) => /^(?:electron|src|ios|mac|swift)\//u.test(rel),
    count: (text) => countMatches(codeWithoutComments(text), networkErrorOwnerHits),
  },
  {
    id: 'loopback-literal',
    owners: new Set(['src/domain/loopbackUrl.ts']),
    count: (text) => countMatches(text, loopbackLiteral),
  },
  {
    id: 'packaged-env-seams',
    owners: new Set(['electron/devOnlyEnv.ts']),
    paths: (rel) => rel.startsWith('electron/') && !rel.startsWith('electron/testFixtures/'),
    count: (text) => countMatches(text, launchEnvSeamRead),
  },
  {
    id: 'provider-key-loopback',
    count: (text) => countMatches(text, providerKeyLoopback),
  },
  {
    id: 'path-contain',
    // SandboxProfile's overlap check is the seatbelt profile's, not a vault path (it does not take SyncCore).
    // The file list's prefix strip stays in the file browser: a window must not import the device index (READ-6).
    paths: notDevTool,
    owners: new Set([
      'electron/vaultPathTrust.ts',
      'src/services/deviceIndex/platform.ts',
      'src/services/vaultFileBrowser.ts',
      'swift/PoutineSyncCore/Sources/PoutineSyncCore/MountedVaultRegistry.swift',
      'swift/PoutineSyncCore/Sources/PoutineSyncCore/VaultPathContainment.swift',
      'mac/SandboxHelper/Sources/PoutineSandboxHelperCore/SandboxProfile.swift',
    ]),
    count: (text) => countMatches(text, pathContain),
  },
  {
    id: 'swift-toolchain',
    extensions: new Set(['.swift', '.pbxproj']),
    count: (text) => countMatches(text, swiftToolchain),
  },
  {
    id: 'bin-shim-spawn',
    tests: true, // the shims are spawned from tests and test tooling
    count: (text) => countMatches(text, binShim),
  },
  {
    id: 'ps-whole-system-command',
    tests: true, // tests list processes the same way scripts do
    count: (text) => countMatches(text, psWholeSystemCommand),
  },
  {
    // A script tells it was run, not imported, with import.meta.main. Comparing process.argv[1]
    // with import.meta.url fails when the script is reached through a symlink (macOS's /var temp
    // folder): Node runs it by its real path, the script runs nothing and exits 0 (S26: every
    // `npm run gate --staged` passed without running a step).
    id: 'direct-run-argv',
    count: (text) => countMatches(text, /process\.argv\[1\][^\n]{0,80}import\.meta\.url|import\.meta\.url[^\n]{0,40}process\.argv\[1\]/g),
  },
  {
    // Process start time has one owner, electron/processStartTime.ts (kernel, no spawn).
    // `lstart=` is the old `ps` clock: any copy fails (WN6).
    id: 'process-start-ps',
    count: (text) => countMatches(text, /lstart=/g),
  },
  {
    id: 'model-id-literal',
    paths: (rel) => (rel.startsWith('src/') || rel.startsWith('electron/')) && notDevToolOrTestSupport(rel),
    count: (text) => countMatches(text, (modelIdLiteral ??= catalogModelIdLiteral())),
  },
  {
    id: 'limits-literal',
    // The owner of size limits names the unit the others import.
    owners: new Set(['src/domain/limits.ts']),
    count: (text) => countMatches(text, limitsLiteral),
  },
  {
    id: 'vault-backup-copy',
    // The IPC channel table's row declares the channel, and PlatformApi's member names it to take
    // the row's types; neither copies anything (X#8).
    owners: new Set(['electron/vaultBackupCopy.ts', 'electron/vaultBackupCopyFilter.ts', 'src/platform/ipcChannels.ts', 'src/platform/platformApiTypes.ts', 'src/vite-env.d.ts']),
    count: (text) => countMatches(text, vaultBackupCopy),
  },
  {
    // SY12: a vault folder copy holds the repo write lock, so a LAN sync or an autocommit can't
    // tear the copied `.git`. A file's `copyFilteredTree(` calls beyond its `withRepoWriteLock(`
    // calls are copies without it (the owner, electron/atomicWrite.ts, only defines it).
    id: 'vault-copy-holds-repo-lock',
    count: (text) => Math.max(0, countMatches(text, copyFilteredTreeCall) - countMatches(text, repoWriteLockCall)),
  },
  {
    id: 'person-merge',
    owners: new Set(['src/domain/mergePeople.ts', 'src/app/orchestrators/personOrchestrators.ts']),
    count: (text) => countMatches(text, personMerge),
  },
  {
    id: 'file-intake-cap',
    owners: new Set(['src/domain/fileIntake.ts']),
    paths: (rel) => rel.startsWith('src/') || rel.startsWith('electron/'),
    count: (text) => countMatches(text, userFileRead),
  },
  {
    id: 'media-type-table',
    owners: new Set(['src/domain/mediaTypes.ts']),
    // appProtocol.ts serves only the renderer bundle's own files (dist/, with charsets), never a user file.
    paths: (rel) => (rel.startsWith('src/') || rel.startsWith('electron/')) && rel !== 'electron/appProtocol.ts',
    count: (text) => countMatches(text, mediaTypeEntry),
  },
  {
    id: 'chat-delete-owner',
    owners: new Set(['src/services/chatVault.ts', 'src/app/orchestrators/chatDeleteOrchestrator.ts']),
    count: (text) => countMatches(text, chatFilesDelete),
  },
  {
    id: 'note-asset-copy',
    owners: new Set(['src/app/noteAssetCopy.ts']),
    count: (text) => (noteAssetFolder.test(text) ? countMatches(text, noteAssetWrite) : 0),
  },
  {
    id: 'component-install-owner',
    paths: isAppProdPath,
    count: (text, rel) => (isComponentOwnerPath(rel) ? 0 : countMatches(text, componentInstall)) + countMatches(text, containerRun),
  },
  {
    id: 'ollama-model-fetch-owner',
    paths: (rel) => isAppProdPath(rel) && !isComponentOwnerPath(rel),
    count: (text) => countMatches(text, ollamaModelFetch),
  },
  {
    id: 'ollama-off-loopback',
    owners: new Set([
      'swift/PoutineSyncCore/Sources/PoutineSyncCore/LanOllamaRelay.swift',
      'swift/PoutineSyncCore/Sources/PoutineLanApple/LanOllamaLoopbackForwarder.swift',
      'swift/PoutineSyncCore/Sources/PoutineLanApple/LanTcpSyncTransport.swift',
    ]),
    // App code only: developer scripts under scripts/ (mirror and import smokes) are never shipped.
    paths: (rel) => !rel.startsWith('scripts/'),
    count: (text) => countMatches(text, ollamaRebind) + (ollamaMention.test(text) ? countMatches(text, socketListener) : 0),
  },
  {
    id: 'no-registry-hosts-outside-owner',
    owners: new Set(['electron/components/componentSources.ts']),
    paths: isAppProdPath,
    count: (text) => countMatches(text, registryHosts),
  },
  {
    // CMP2: Settings -> Components is the only renderer surface that changes a component or a download source.
    id: 'component-pane-owner',
    owners: new Set(['src/app/useComponentsPane.ts', 'src/app/useComponentSources.ts', 'src/platform/capacitorPlatformApi.ts']),
    paths: (rel) => rel.startsWith('src/'),
    count: (text) => countMatches(text, componentPaneAction),
  },
  {
    // D#1: a renderer save that runs when a timer ends is written at quit, a vault switch or a
    // LAN pre-sync only through src/app/pendingSaves.ts (createDebouncedSave). A bare timer
    // drops the last edit when the window goes first.
    id: 'debounced-save',
    owners: new Set(['src/app/pendingSaves.ts']),
    paths: (rel) => rel.startsWith('src/'),
    count: (text) => countMatches(text, timerDrivenSave),
  },
  {
    // PV7: one vault-log retention owner (src/domain/vaultLogRetention.ts holds the numbers,
    // electron/vaultLogRetention.ts applies them).
    id: 'vault-log-retention',
    owners: new Set(['electron/vaultLogRetention.ts', 'src/domain/vaultLogRetention.ts']),
    count: (text) => vaultLogPruneLines(text),
  },
  {
    id: 'vault-flush',
    count: (text) => vaultFlushDirectCalls(text),
  },
  {
    id: 'rollback-conditional-write',
    paths: isAppProdPath,
    count: (text) => unconditionalRollbackWrites(text),
  },
  {
    id: 'extract-verifies-integrity',
    paths: isAppProdPath,
    count: (text) => extractsWithoutIntegrity(text),
  },
  {
    id: 'vault-tracked-path-owner',
    owners: new Set(['electron/vaultGitExclusions.ts']),
    paths: (rel) => vaultCommitterFiles.has(rel) || rel.endsWith('.swift'),
    count: (text, rel) => vaultCommitPathFilters(text, rel),
  },
  {
    id: 'project-parent-write',
    paths: isAppProdPath,
    count: (text) => coordinatorsWithoutParentCheck(text),
  },
  {
    id: 'restore-moves-leftovers',
    paths: isAppProdPath,
    count: (text) => restoreCheckoutsWithoutLeftoversMoved(text),
  },
  {
    id: 'string-path-join',
    owners: new Set(['src/domain/vaultPathIdentity.ts']),
    paths: isRendererSource,
    count: (text) => (text.match(stringPathJoin) ?? []).length,
  },
  {
    id: 'toml-scalar-owner',
    owners: new Set(['src/domain/tomlReader.ts']),
    paths: isAppProdPath,
    count: (text) => extraTomlEncoders(text),
  },
  {
    id: 'chat-provider-owner',
    owners: new Set(['src/services/chatProvider.ts']),
    paths: isRendererSource,
    count: (text) => countMatches(text, chatContractDeclaration),
  },
  {
    id: 'settings-patch-owner',
    owners: new Set(['src/services/appSettingsPatch.ts', 'src/platform/capacitorPlatformApi.ts']),
    paths: (rel) => rel.startsWith('src/'),
    count: (text) => countMatches(text, appSettingsWriteCall),
  },
  {
    // J6-1 (SEC-9): text is embedded only where the consent gate runs. Queries go through
    // semanticSearchRows; documents through the background pipeline, gated by backgroundEmbeddingGate.
    // electron/localModelRelay.ts only names the path in its allowlist; it embeds nothing.
    id: 'query-embedding',
    owners: new Set(['src/services/semanticSearchService.ts', 'src/app/useEmbeddingIndexSync.ts', 'src/services/ai.ts', 'src/services/aiProviders.ts', 'src/services/ollamaChatProvider.ts', 'electron/localModelRelay.ts']),
    paths: isAppProdPath,
    count: (text) => countMatches(text, ollamaEmbedCall),
  },
  {
    id: 'seeded-prng-owner',
    owners: new Set(['src/domain/seededRandom.ts']),
    tests: true,
    count: (text) => countMatches(text, mulberryStep),
  },
  {
    id: 'diagnostic-excerpt',
    paths: isAppProdPath,
    count: (text) => diagnosticExcerptKeys(text),
  },
  {
    // D1e: tag, truncated className, action and input kind live in describeElement.
    id: 'element-diagnostic-probe',
    owners: new Set(['src/services/runtimeDiagnostics.ts']),
    paths: isAppProdPath,
    count: (text) => countMatches(text, elementDiagnosticProbe),
  },
  {
    // D1f: one figure shell for bespoke Learn visuals.
    id: 'viz-frame',
    owners: new Set(['src/learn/viz/VizFrame.tsx']),
    paths: (rel) => rel.startsWith('src/learn/viz/'),
    count: (text) => countMatches(text, vizFigureShell),
  },
  {
    // OB4: one Copy Diagnostics file writer. electron/main.ts saveDiagnosticBundle writes the
    // text from electron/diagnosticBundle.ts. iOS shares that text and writes no vault file.
    id: 'diagnostics-export-owner',
    paths: isAppProdPath,
    count: (text) => countMatches(text, diagnosticExportWrite),
  },
  {
    id: 'entitlements-per-binary',
    owners: new Set(['scripts/mac-sign.mjs']),
    paths: (rel) => !rel.endsWith('Package.swift'),
    count: (text) => countMatches(text, entitlementsChoice),
  },
  {
    // One marketing version and one build number (package.json, generated xcconfig). A literal in an Info.plist or pbxproj is a second copy.
    id: 'version-source',
    owners: new Set(['scripts/lib/versionSource.mjs']),
    extensions: new Set(['.plist', '.pbxproj']),
    paths: (rel) => rel.endsWith('Info.plist') || rel.endsWith('.pbxproj'),
    count: (text) => literalVersionHits(text),
  },
  {
    id: 'read-unavailable-copy',
    owners: new Set(['src/services/readModel/readFailures.ts']),
    paths: isAppProdPath,
    count: (text) => countMatches(text, readUnavailableCopy),
  },
  {
    id: 'sql-in-list',
    owners: new Set(['src/services/readModel/sqlInList.ts']),
    paths: isAppProdPath,
    count: (text) => countMatches(text, sqlPlaceholderList),
  },
  {
    id: 'provider-error-body',
    paths: (rel) => rel.startsWith('src/services/ai'),
    count: (text) => countMatches(text, rawProviderBody),
  },
  {
    // CW4: a raw error.message as a result's reason. The owner is errorCore; pins fall as sites call it.
    id: 'error-message-reason',
    owners: new Set(['src/domain/errorText/errorCore.ts']),
    paths: isAppProdPath,
    count: (text) => countMatches(text, errorMessagePassthrough),
  },
  {
    id: 'app-error-entry',
    owners: new Set(['src/services/vaultFileErrorMessage.ts']),
    paths: isAppProdPath,
    count: (text) => countMatches(text, rawAppErrorEntry),
  },
  {
    id: 'app-error-list',
    owners: new Set(['src/app/appNoticeStore.ts']),
    paths: isAppProdPath,
    count: (text) => countMatches(text, appErrorList),
  },
  {
    id: 'electron-session-policy',
    owners: new Set(['electron/browserSessionPolicy.ts']),
    paths: (rel) => rel.startsWith('electron/') && !rel.startsWith('electron/testFixtures/'),
    count: (text) => unpolicedSessions(text),
  },
  {
    // SM1: one native context menu, built in main from the context-menu params. A second
    // `webContents.on('context-menu'` handler would stack a second menu on the same click.
    id: 'context-menu-owner',
    owners: new Set(['electron/contextMenu.ts']),
    paths: (rel) => rel.startsWith('electron/'),
    count: (text) => countMatches(text, /\.on\(\s*['"]context-menu['"]/g),
  },
  {
    // OB1: every window gets the crash handlers (log, reload once, then the recovery screen).
    id: 'window-crash-handlers',
    paths: (rel) => rel.startsWith('electron/'),
    count: (text) => Math.max(0, countMatches(text, /\bnew BrowserWindow\s*\(/g) - countMatches(text, /\battachWindowCrashHandlers\s*\(/g)),
  },
  {
    // W16: Reduce Motion is read in one place per language: the CSS media query only in
    // src/styles/motion.css (one block), the JS matchMedia only in motionHooks.ts's prefersReducedMotion().
    id: 'reduced-motion-owner',
    extensions: withCss,
    owners: new Set(['src/styles/motion.css', 'src/components/motionHooks.ts']),
    count: (text) => countMatches(text, reducedMotionQuery),
  },
  {
    // A11-12: a smooth scroll (the JS behavior option, or CSS scroll-behavior) only through
    // motionHooks.ts's scrollBehavior(), which jumps under Reduce Motion.
    id: 'smooth-scroll-unguarded',
    extensions: withCss,
    owners: new Set(['src/components/motionHooks.ts']),
    count: (text) => countMatches(text, smoothScroll),
  },
  {
    // KF3/Z3: a dialog, sheet, popover or menu gives focus back to its invoker only through the
    // modal owner (src/components/modalLayer.ts). A `.focus()` right after a close call is a copy.
    id: 'focus-restore-owner',
    owners: new Set(['src/components/modalLayer.ts']),
    paths: (rel) => rel.startsWith('src/'),
    count: (text) => countMatches(text, adHocFocusRestore),
  },
  {
    // B15: one recurrence control for tasks and routines. A UI file that turns a recurrence rule
    // or a cron into controls (the task rule or cron preset codecs, the picker's markup, or a
    // cron text field) is a second picker.
    id: 'recurrence-picker',
    owners: new Set(['src/components/RecurrencePicker.tsx']),
    paths: (rel) => rel.startsWith('src/components/') || rel.startsWith('src/app/'),
    count: (text) => countMatches(text, recurrencePickerCopy),
  },
  {
    // Z13: one owner per runtime asks for OS permissions. The Watch app can't link
    // PoutineMobileCore, so WatchAudioRecorder is its own (microphone-only) owner.
    id: 'permission-owner',
    owners: new Set([
      'src/platform/permissionRequests.ts',
      'ios/PoutineMobileCore/Sources/PoutineMobileCore/PermissionRequests.swift',
      'ios/WatchQuickCapture/WatchAudioRecorder.swift',
    ]),
    count: (text) => countMatches(text, rawPermissionRequest),
  },
  {
    // R21: one consent owner. The kinds, keys, words and readers are src/domain/consents.ts; the
    // renderer reads and writes them only through src/services/consentStore.ts.
    id: 'consent-owner',
    owners: new Set(['src/domain/consents.ts', 'src/services/consentStore.ts']),
    // tests/ is not a shared scan root. An e2e seed lives there and is not a *.test.ts path.
    extraRoots: ['tests'],
    paths: (rel) => rel.startsWith('src/') || rel.startsWith('electron/') || rel.startsWith('tests/'),
    count: (text) => countMatches(text, consentKeyUse),
  },
  {
    // Y16: every :hover style sits inside `@media (hover: hover)`, the one hover guard.
    id: 'hover-guard',
    extensions: new Set(['.css']),
    count: (text) => unguardedHoverRules(text),
  },
  {
    id: 'relay-import-verifies-device',
    extensions: new Set(['.swift']),
    count: (text) => relayImportsWithoutDeviceCheck(text),
  },
  {
    id: 'vault-format-gate',
    extensions: new Set(['.swift', '.ts']),
    count: (text) => vaultFormatGateMisses(text) + vaultOpenGateMisses(text),
  },
  {
    // R29b: every Swift Data.write(to:) and FileManager.createFile(atPath:) is VaultFileAccess.
    // UI tests are not production writers (the scanner's test-path rule does not cover AppUITests).
    id: 'swift-raw-write',
    owners: new Set(['swift/PoutineFileProtection/Sources/PoutineFileProtection/VaultFileAccess.swift']),
    extensions: new Set(['.swift']),
    paths: (rel) => !/UITests?\//u.test(rel),
    count: (text) => countMatches(text, /\.write\(to:|(?<!VaultFileAccess\.)createFile\(atPath:/g),
  },
  {
    // L1: one codec owns the object-link address. A comment is not a second builder.
    id: 'link-address',
    count: (text) => objectLinkLiterals(text),
    owners: new Set([
      'src/domain/objectReferenceLinks.ts',
      'ios/PoutineMobileCore/Sources/PoutineCapture/CaptureObjectFiles.swift',
    ]),
  },
  {
    // C3: an id's kind comes from objectKindForId (chat and day stay in the link codec).
    id: 'id-kind-prefix',
    count: (text) => idKindPrefixHits(text),
    owners: new Set([
      'src/domain/objectKindConfig.ts',
      'src/domain/objectReferenceLinks.ts',
    ]),
  },
  {
    // C12: one eval-tab list. A second array of the four viewer tabs is a local eval-view set.
    id: 'eval-view-set',
    owners: new Set(['src/domain/taskEvalNavTabs.ts']),
    count: (text) => countMatches(text, /(?<![^\]])[^\[\]]*\[(?:(?!['"]test-gen['"])[^\]])*['"]test-gen['"](?:(?!['"]pairs['"])[^\]])*['"]pairs['"](?:(?!['"]eval['"])[^\]])*['"]eval['"](?:(?!['"]model-comparison['"])[^\]])*['"]model-comparison['"][^\]]*\]/g),
  },
  {
    // D8 (VF9/VF10, CH9): one TOML owner. Only tomlReader.ts imports smol-toml: vault objects,
    // the merge engine, Learn concept and rebuild files and the unknown-key writer call its parse,
    // stringify and frontmatter split. Test files and the kindBranchScan test tool are exempt.
    id: 'toml-parse-owner',
    owners: new Set(['src/domain/tomlReader.ts']),
    paths: (rel) => /^(?:electron|src|shared)\//u.test(rel) && rel !== 'src/tests/kindBranchScan.ts',
    count: (text) => countMatches(codeWithoutComments(text), smolTomlImport),
  },
  {
    // UI-2: one haptic player. Learn and gestures call playHaptic; only that file imports the plugin.
    id: 'haptics-owner',
    owners: new Set(['src/platform/haptics.ts']),
    count: (text) => countMatches(text, capacitorHapticsImport),
  },
  {
    // Z15: one windowing hook. A file that observes resize and reads a viewport (scrollTop and
    // clientHeight) is a list windower; useListWindow is the only one. A pin to the bottom
    // subscribes through observeResize there, so it does not also construct the observer.
    id: 'windowing-owner',
    owners: new Set(['src/components/useListWindow.ts']),
    paths: (rel) => /^src\/.*\.tsx?$/u.test(rel),
    count: (text) => {
      const code = codeWithoutComments(text)
      return /\bnew ResizeObserver\(/u.test(code) && /\.scrollTop\b/u.test(code) && /\.clientHeight\b/u.test(code) ? 1 : 0
    },
  },
  {
    // PF10: object lists are windowed. Turning a list's windowing off is a strict 0.
    id: 'list-virtualize-off',
    owners: new Set(),
    paths: (rel) => /^src\/.*\.tsx$/u.test(rel),
    count: (text) => countMatches(codeWithoutComments(text), /\bvirtualize=\{false\}/gu),
  },
  {
    // R25 (#15): useTranscription owns dictation; its readouts module is the only importer of
    // DictationAction, so no recording surface composes the status, meter and discard itself.
    id: 'dictation-owner',
    owners: new Set(['src/components/DictationReadouts.tsx']),
    count: (text) => countMatches(text, dictationActionImport),
  },
  {
    // Z12: one reader of this device's IANA zone. Everyone else calls deviceTimeZone().
    id: 'device-timezone-read',
    owners: new Set(['src/domain/dateKeys.ts', 'electron/main.ts']),
    count: (text) => countMatches(text, /resolvedOptions\(\)\.timeZone/g),
  },
  {
    // Z12/P4: one power reader per runtime. Callers ask the owner, not the host API.
    id: 'power-owner',
    owners: new Set([
      'src/domain/powerState.ts',
      'electron/powerState.ts',
      'ios/PoutineMobileCore/Sources/PoutineMobileCore/PowerStateReader.swift',
    ]),
    count: (text) => countMatches(text, /getBattery|isOnBatteryPower\(|isLowPowerModeEnabled|isBatteryMonitoringEnabled|'on-battery'|"on-battery"|'on-ac'|"on-ac"/g),
  },
  {
    // A8: a live table is inserted only by notes.insertLiveTable. A toolbar case that
    // does not call that command, or a fence written outside the command owner, is a second insert.
    id: 'live-table-insert',
    owners: new Set(['src/app/noteLiveTableCommand.ts']),
    paths: (rel) => rel.startsWith('src/components/') || rel.startsWith('src/app/'),
    count: (text) => liveTableInsertHits(text),
  },
  {
    // CUT-4: the note toolbar has no Diff mode. History's Show changes is the diff.
    id: 'note-diff-toggle',
    paths: (rel) => rel.startsWith('src/'),
    count: (text) => countMatches(text, noteDiffToggle),
  },
  {
    // CUT-2: the note panel has no floating Extract flashcards section. The menu opens the sheet.
    id: 'floating-extract-flashcards',
    paths: (rel) => rel.startsWith('src/'),
    count: (text) => floatingExtractFlashcardsHits(text),
  },
  {
    // UI-3: only the shared header positions panel actions, and its desktop row stays in flow.
    id: 'floating-panel-actions',
    extensions: new Set(['.css']),
    count: (text, rel) => floatingPanelActionHits(text, rel),
  },
  {
    // A4: view-block renderers do not build object links or open tabs. The owners
    // (viewCellLink.ts, liveObjectLabel.ts) sit outside this path filter.
    id: 'view-cell-link',
    owners: new Set(['src/domain/viewCellLink.ts', 'src/domain/liveObjectLabel.ts']),
    paths: (rel) => rel.startsWith('src/components/PoutineView') || rel === 'src/domain/poutineViewRollups.ts',
    count: (text) => countMatches(text, viewCellLinkBypass),
  },
  {
    // D4d: components render markdown through react-markdown (the Guides, chat, Learn) or the note
    // editor (its markdown model owns the heading outline); none splits markdown into lines and guesses headings.
    id: 'markdown-render-owner',
    owners: new Set(['src/components/MarkdownBodyEditorModel.ts']),
    paths: (rel) => rel.startsWith('src/components/') || rel.startsWith('src/learn/components/'),
    count: (text) => countMatches(text, handRolledMarkdownRender),
  },
  {
    // A5: view-block components show headers, values, group rows, the footer and the empty
    // state through the field formatter in viewCellLink.ts, never a raw field name, kind or id.
    id: 'view-cell-format',
    owners: new Set(['src/domain/viewCellLink.ts']),
    paths: (rel) => rel.startsWith('src/components/PoutineView'),
    count: (text) => countMatches(text, viewCellRawText),
  },
  {
    id: 'mcp-one-executor',
    owners: new Set(['src/services/chatToolRun.ts']),
    count: (text, rel) => countMatches(text, catalogReadHelperCall) + (catalogExecutorSurfaces.has(rel) ? countMatches(text, chatToolQueryCall) : 0),
  },
  {
    id: 'stream-reader',
    owners: new Set(['src/domain/streamReaders.ts']),
    count: (text) => countMatches(text, responseBodyReader),
  },
  {
    id: 'prompt-untrusted-block',
    owners: new Set(['src/domain/untrustedBlock.ts']),
    count: (text) => countMatches(text, promptUntrustedInterpolation),
  },
  {
    // UI-2 / X#14: one declaration each. The first in the owner file is the implementation;
    // a second declaration there, or any declaration elsewhere, is a copy.
    id: 'shared-helper-declaration',
    // TypeScript and JavaScript only: a Swift `let` of the same name is another language's value.
    paths: (rel) => /\.(?:[cm]?js|tsx?)$/.test(rel),
    count: extraSharedHelperDeclarations,
  },
  {
    // UI-2 / X#14: an inline copy of a shared helper's body is a declaration under no name.
    id: 'shared-helper-inline',
    owners: new Set(Object.values(sharedHelperOwners)),
    paths: (rel) => isAppProdPath(rel) && /\.tsx?$/.test(rel),
    count: inlineSharedHelperForms,
  },
  {
    // Y10: a bulk action applies to every selected target. targets[0] in a bulk handler is the first row only.
    id: 'bulk-targets',
    paths: isAppProdPath,
    count: (text) => {
      const code = codeWithoutComments(text)
      if (!/\bisBulk\b|objectBulkDeleteAction/.test(code)) return 0
      return countMatches(code, /targets\[0\]/g)
    },
  },
  {
    // W14: one registerPlugin per Capacitor plugin name. The earliest path keeps it.
    // A later call of the same name, in that file or another, is a second registration.
    id: 'register-plugin-once',
    count: () => 0,
    occurrences: registerPluginNames,
  },
]

/** Comments drop out of a concern scan. `://` inside a string is not a line comment. */
function codeWithoutComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

const registerPluginCall = /(?<![\w.])registerPlugin(?:\s*<[\w\s,.<>]*>)?\s*\(\s*['"]([A-Za-z_][\w]*)['"]/g

/** Capacitor plugin names passed to registerPlugin, in source order. A comment is not a call. */
function registerPluginNames(text) {
  return [...codeWithoutComments(text).matchAll(registerPluginCall)].map((match) => match[1])
}

/**
 * For each name, the earliest path keeps the first call. Every later call is one hit
 * on the file that made it. Same-file calls stay in source order.
 */
function applyNameOccurrences(counts, seenNames) {
  const grouped = new Map()
  for (const { id, rel, names } of seenNames) {
    let byName = grouped.get(id)
    if (!byName) grouped.set(id, byName = new Map())
    names.forEach((name, index) => {
      const sites = byName.get(name) ?? []
      sites.push({ rel, index })
      byName.set(name, sites)
    })
  }
  for (const [id, byName] of grouped) {
    for (const sites of byName.values()) {
      sites.sort((left, right) => compareCodePoints(left.rel, right.rel) || left.index - right.index)
      for (const site of sites.slice(1)) counts[id][site.rel] = (counts[id][site.rel] ?? 0) + 1
    }
  }
}

const objectLinkLiteral = /poutine:\/\/object\//g
function objectLinkLiterals(text) {
  return countMatches(codeWithoutComments(text), objectLinkLiteral)
}

const idKindPrefix = /(?:\b[\w$]*[iI]d|\b[\w$]*\.id)\s*\??\.\s*startsWith\(\s*['"][a-z][a-z0-9]*_['"]\s*\)/g
function idKindPrefixHits(text) {
  return countMatches(codeWithoutComments(text), idKindPrefix)
}
/** A8: ```poutine-view fences, and an insert-view handler that never reaches the command. */
const liveTableFence = /```poutine-view/g
const insertViewCase = /case\s+['"]insert-view['"]/g
function liveTableInsertHits(text) {
  const fences = countMatches(text, liveTableFence)
  const cases = countMatches(text, insertViewCase)
  const routed = /notes\.insertLiveTable|runInsertLiveTable\s*\(/.test(text)
  return fences + (routed ? 0 : cases)
}

/** CUT-4: the removed note Diff action, or a view mode set to diff. */
const noteDiffToggle = /note-view-diff|setViewMode\(\s*['"]diff['"]\s*\)/g

/** CUT-2: a note Extract flashcards section that is not inside the menu's sheet. */
function floatingExtractFlashcardsHits(text) {
  const code = codeWithoutComments(text)
  let hits = 0
  for (const match of code.matchAll(/<FlashcardExtractionSection\b/g)) {
    const index = match.index ?? 0
    const rest = code.slice(index)
    const end = rest.search(/\/>|<\/FlashcardExtractionSection>/)
    const tag = end === -1 ? rest : rest.slice(0, end)
    if (!/sourceId=\{\s*note\.id\s*\}/.test(tag)) continue
    const before = code.slice(0, index)
    const open = before.lastIndexOf('<BottomSheet')
    const close = before.lastIndexOf('</BottomSheet>')
    if (open === -1 || close > open) hits += 1
  }
  return hits
}

function swiftGitignoreLines(text) {
  const lines = []
  for (const line of markdownTextLines(text)) {
    const match = line.match(/^\s+("(?:\\.|[^"\\])*"),\s*$/)
    if (match) lines.push(JSON.parse(match[1]))
  }
  return lines
}

function sameLines(left, right) {
  return left.length === right.length && left.every((line, index) => line === right[index])
}

// R14: a `.catch(() => undefined)` / `.catch(() => {})` whose statement writes, deletes or
// commits hides a failed write. Those sites report through notify or the runtime logger; the
// catches that stay are cleanup work (temp and staging files, listener/queue teardown, an
// operation whose error another channel already reports), each listed under
// checks['swallowed-catch-cleanup'][file] as {match, times, why} where `match` is a precise
// fragment of the statement and `times` (default 1) is how many sites it covers.
// A handler that ignores the error and answers nothing or a literal (SEC-R9): `() => undefined|null|false|true|0|''|[]|{}`,
// with an optional unused parameter.
const swallowedCatchSite = /\.catch\(\s*\(\s*(?:_\w*\s*)?\)\s*=>\s*(?:undefined|null|false|true|0|void 0|''|""|\[\s*\]|\{\s*\})\s*\)/g
const writePathCalleeCall = /\b(?:writeVaultFile|deleteVaultFile|deleteFile|commitVault|writeVaultTextIfUnchanged|clearLocalSaveConflict|rememberVaultKeyForRoot|setMembersFileOwed|appendLog|appendMirrorRunLog|pruneRuns|restoreObjectAssetsFromTrash|discardDraftCreatedFiles|forgetMountedFolderGrant|removeStaleVaultTempFiles|removeBackupItemPath|removeInsideRoot|removePathIfPresent|removeTree|removeTreeSync|removePathSync|setPathMode|unlink|chmod|rm|walk|submitRetry|commitWork|updateMainIndexPortVaults|reportQueueCommitToIndexService|unwatchVault|cardApplyReview|snoozeTasks\w*|answerCloudDeletionQuestion|saveOllamaModelSourceChoice|browserHistoryClear|syncTrackerMirrorNow|insertMarkdown|acknowledgeShare|writeAppSettingsPatch|updateAppSettingsEntries|runNoteAssetCleanupAfterSave|setHold|markNativePaperRowCreateFailed|markPersonCreateFailed|setMembersFileOwed)(?:\s*\?\.)?\s*\(/
const writePathCalleeProperty = /\b(?:_commitQueue|_settingsWriteQueue|createAttempts\.save|clients\.delete|writeCoordinator\.flush)\b/

/** The statement around a `.catch(...)`: the chain it belongs to, no neighbouring statements. */
function swallowStatement(lines, index) {
  const parts = [lines[index]]
  if (/^\s*[.)}]/.test(lines[index])) {
    // A chain continuation (`.catch` or `}).catch`): back over the chain's tail lines
    // (`.then(`, `})`), then one more line for the chain's head.
    let j = index - 1
    while (j >= 0 && /^\s*[.)}]/.test(lines[j])) {
      parts.unshift(lines[j])
      j--
    }
    if (j >= 0 && lines[j].trim()) parts.unshift(lines[j])
  } else {
    // The catch sits on the statement's own line: take the chain's tail lines after it.
    for (let j = index + 1; j < lines.length && j - index <= 2; j++) {
      if (!/^\s*\./.test(lines[j])) break
      parts.push(lines[j])
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

/**
 * An empty catch (whitespace and comments only) at the start of `text`.
 * A scan, not a regex: a repeated comment alternative backtracked exponentially.
 */
export function isEmptyCatch(text) {
  let i = 0
  const n = text.length
  const space = () => {
    while (i < n && /\s/.test(text[i])) i += 1
  }
  space()
  if (!text.startsWith('catch', i)) return false
  i += 5
  space()
  if (text[i] === '(') {
    i += 1
    while (i < n && text[i] !== ')') i += 1
    if (text[i] !== ')') return false
    i += 1
    space()
  }
  if (text[i] !== '{') return false
  i += 1
  while (i < n) {
    if (text[i] === '}') return true
    if (/\s/.test(text[i])) {
      i += 1
      continue
    }
    if (text.startsWith('//', i)) {
      i += 2
      while (i < n && text[i] !== '\n') i += 1
      continue
    }
    if (text.startsWith('/*', i)) {
      const close = text.indexOf('*/', i + 2)
      if (close < 0) return false
      i = close + 2
      continue
    }
    return false
  }
  return false
}

/** `try { ...write... } catch {}` with an empty (or comment-only) catch body: [{line, statement}]. */
function emptyTryCatchSites(text) {
  const found = []
  const tryOpen = /\btry\s*\{/g
  let match
  while ((match = tryOpen.exec(text))) {
    let depth = 1
    let cursor = match.index + match[0].length
    while (cursor < text.length && depth > 0) {
      if (text[cursor] === '{') depth++
      else if (text[cursor] === '}') depth--
      cursor++
    }
    if (!isEmptyCatch(text.slice(cursor))) continue
    const body = text.slice(match.index + match[0].length, cursor - 1)
    found.push({ line: splitLines(text.slice(0, match.index)).length, statement: body.replace(/\s+/g, ' ').trim() })
  }
  return found
}

export function swallowedCatchSites(root) {
  const wanted = new Set(['.ts', '.tsx', '.mts', '.cts', '.mjs'])
  const sites = []
  for (const { path, rel, ext } of concernScanFiles(root, wanted)) {
    if (!isAppProdPath(rel) || rel.includes('/testFixtures/') || isTestPath(rel)) continue
    let text
    try {
      text = readFileSync(path, 'utf8')
    } catch {
      // best-effort: a file that cannot be read is skipped
      continue
    }
    const lines = splitLines(text)
    for (let index = 0; index < lines.length; index++) {
      if (!lines[index].includes('.catch(')) continue
      swallowedCatchSite.lastIndex = 0
      if (!swallowedCatchSite.test(lines[index])) continue
      const statement = swallowStatement(lines, index)
      if (!writePathCalleeCall.test(statement) && !writePathCalleeProperty.test(statement)) continue
      sites.push({ rel, line: index + 1, statement })
    }
    for (const { line, statement } of emptyTryCatchSites(text)) {
      if (!writePathCalleeCall.test(statement) && !writePathCalleeProperty.test(statement)) continue
      sites.push({ rel, line, statement })
    }
  }
  return sites
}

function swallowedCatchCleanupEntries(allowlist) {
  const block = allowlist.checks?.['swallowed-catch-cleanup']
  if (block === undefined) return []
  if (!block || typeof block !== 'object' || Array.isArray(block)) return null
  return block
}

export function swallowedCatchCleanupProblems(root, allowlist) {
  const entries = swallowedCatchCleanupEntries(allowlist)
  if (entries === null) {
    return [`swallowed-catch-cleanup: checks['swallowed-catch-cleanup'] must be a table of file -> [{match, times?, why}].`]
  }
  const sites = swallowedCatchSites(root)
  const byFile = new Map()
  for (const site of sites) {
    const list = byFile.get(site.rel) ?? []
    list.push(site)
    byFile.set(site.rel, list)
  }
  const problems = []
  const covered = new Set()
  for (const [file, list] of Object.entries(entries)) {
    if (!Array.isArray(list)) {
      problems.push(`swallowed-catch-cleanup: ${file} must be a list of {match, times?, why}.`)
      continue
    }
    const sitesHere = byFile.get(file) ?? []
    for (const entry of list) {
      const match = entry && typeof entry.match === 'string' ? entry.match : ''
      const why = entry && typeof entry.why === 'string' ? entry.why.trim() : ''
      const times = entry && typeof entry.times === 'number' ? entry.times : 1
      if (!match || !why) {
        problems.push(`swallowed-catch-cleanup: ${file} has an entry without a match fragment or a why.`)
        continue
      }
      const hits = sitesHere.filter((site) => site.statement.includes(match))
      if (hits.length !== times) {
        problems.push(`swallowed-catch-cleanup: ${file} entry "${match}" covers ${hits.length} site(s), expected ${times}.`)
        continue
      }
      for (const hit of hits) covered.add(`${hit.rel}:${hit.line}`)
    }
  }
  for (const site of sites) {
    if (covered.has(`${site.rel}:${site.line}`)) continue
    problems.push(`swallowed-catch-cleanup: ${site.rel}:${site.line} swallows a write-path call; report it (notify or the runtime logger) or list the cleanup in checks['swallowed-catch-cleanup'] with a why.`)
  }
  return problems
}


export function vaultGitignoreSourceProblems(root) {
  const exclusionsPath = join(root, 'shared/vault-git-exclusions.json')
  const gitignorePath = join(root, 'shared/vault-gitignore.json')
  const swiftPath = join(root, 'swift/PoutineGitCore/Sources/PoutineGitCore/VaultGitignore.generated.swift')
  const hasExclusions = existsSync(exclusionsPath)
  const hasGitignore = existsSync(gitignorePath)
  const hasSwift = existsSync(swiftPath)
  if (!hasExclusions && !hasGitignore && !hasSwift) return []
  if (!hasExclusions) {
    return ['vault-gitignore-source: gitignore patterns exist without shared/vault-git-exclusions.json.']
  }
  let entries
  try {
    entries = JSON.parse(readFileSync(exclusionsPath, 'utf8'))
  } catch {
    return ['vault-gitignore-source: shared/vault-git-exclusions.json is not a JSON array of strings.']
  }
  if (!Array.isArray(entries) || entries.some((entry) => typeof entry !== 'string')) {
    return ['vault-gitignore-source: shared/vault-git-exclusions.json is not a JSON array of strings.']
  }
  let derived
  try {
    derived = vaultGitignoreLinesFromExclusions(entries)
  } catch (error) {
    return [`vault-gitignore-source: ${error instanceof Error ? error.message : String(error)}`]
  }
  const problems = []
  entries.forEach((entry, index) => {
    const directoryRoot = !entry.startsWith('**/') && !entry.includes('*') && !entry.includes('/')
    const line = derived[index]
    if (directoryRoot && !(line.startsWith('/') && line.endsWith('/'))) {
      problems.push(`vault-gitignore-source: directory root ${entry} is not root-anchored (${line}).`)
    }
  })
  if (hasGitignore) {
    let kept = []
    try {
      kept = JSON.parse(readFileSync(gitignorePath, 'utf8'))
    } catch {
      kept = []
    }
    const bare = Array.isArray(kept) ? kept.find((line) => typeof line === 'string' && !line.startsWith('/') && line.endsWith('/')) : undefined
    const detail = bare ? ` ${bare} matches at any depth.` : ''
    problems.push(`vault-gitignore-source: shared/vault-gitignore.json is a hand-kept list.${detail} Patterns are derived from shared/vault-git-exclusions.json.`)
  }
  if (hasSwift) {
    const swiftLines = swiftGitignoreLines(readFileSync(swiftPath, 'utf8'))
    if (!sameLines(swiftLines, derived)) {
      const bare = swiftLines.find((line) => !line.startsWith('/') && line.endsWith('/') && !line.includes('['))
      problems.push(bare
        ? `vault-gitignore-source: ${bare} is not root-anchored. Directory patterns are derived from the exclusions source.`
        : 'vault-gitignore-source: VaultGitignore.generated.swift is not derived from shared/vault-git-exclusions.json.')
    }
  }
  return problems
}

function countMatches(text, pattern) {
  pattern.lastIndex = 0
  return [...text.matchAll(pattern)].length
}

function isTestPath(rel) {
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(rel)
    || /(?:^|\/)Tests?\//u.test(rel)
    || /Tests\.swift$/u.test(rel)
}


/** Every scanned source file under the concern roots: absolute path, repo-relative path, extension. */
export function* concernScanFiles(root, wanted = extensions) {
  for (const file of walkRepoFiles(root, roots, { extensions: wanted, skipDirNames: extraSkipDirs })) {
    if (file.rel.includes('.generated.') || file.rel === 'scripts/check-concern-owners.mjs') continue
    yield file
  }
}

export function scanConcerns(root) {
  const counts = Object.fromEntries(concernChecks.map((check) => [check.id, {}]))
  const seenNames = []
  const record = (check, rel, ext, text) => {
    if (!(check.extensions ?? extensions).has(ext)) return
    if (isTestPath(rel) && !check.tests) return
    if (check.owners?.has(rel) && !check.scanOwners) return
    if (!scriptHitCounts(check, rel)) return
    // A real-vault script keeps the file rules even under scripts/dev, which notDevTool skips.
    if (check.paths && !check.paths(rel) && !(fileRuleIds.has(check.id) && realVaultScripts.has(rel))) return
    const hits = check.count(text, rel)
    if (hits > 0) counts[check.id][rel] = hits
    if (check.occurrences) {
      const names = check.occurrences(text)
      if (names.length) seenNames.push({ id: check.id, rel, names })
    }
  }
  const wanted = new Set(concernChecks.flatMap((check) => [...(check.extensions ?? extensions)]))
  for (const { path, rel, ext } of concernScanFiles(root, wanted)) {
    let text
    try {
      text = readFileSync(path, 'utf8')
    } catch {
      // best-effort: a file that cannot be read is skipped
      continue
    }
    for (const check of concernChecks) record(check, rel, ext, text)
  }
  for (const check of concernChecks) {
    if (!check.extraRoots) continue
    const wantedExt = check.extensions ?? extensions
    for (const { path, rel, ext } of walkRepoFiles(root, check.extraRoots, { extensions: wantedExt, skipDirNames: extraSkipDirs })) {
      if (rel.includes('.generated.') || rel === 'scripts/check-concern-owners.mjs') continue
      let text
      try {
        text = readFileSync(path, 'utf8')
      } catch {
        // best-effort: a file that cannot be read is skipped
        continue
      }
      record(check, rel, ext, text)
    }
  }
  applyNameOccurrences(counts, seenNames)
  for (const id of Object.keys(counts)) {
    counts[id] = Object.fromEntries(Object.entries(counts[id]).sort(([a], [b]) => compareCodePoints(a, b)))
  }
  return counts
}

const NO_POLICY = { warnOnRise: [] }

/**
 * Compares measured counts with the pins. A rise (a new file or a higher count) is a problem,
 * or a warning for a concern the policy lists in `warnOnRise`. A fall is a note.
 * @returns {{ problems: string[], warnings: string[], notes: string[] }}
 */
export function evaluateConcerns(measured, allowlist, policy = NO_POLICY) {
  const warnOnRise = new Set(policy.warnOnRise ?? [])
  const result = { problems: [], warnings: [], notes: [] }
  for (const check of concernChecks) {
    const pinned = allowlist.checks?.[check.id] ?? {}
    const found = measured[check.id] ?? {}
    const rises = warnOnRise.has(check.id) ? result.warnings : result.problems
    for (const [file, hits] of Object.entries(found)) {
      if (!(file in pinned)) {
        rises.push(`${check.id}: ${file} re-implements the concern (${hits} hit${hits === 1 ? '' : 's'}). Call the owner, or the check is missing a primitive.`)
      } else if (hits > pinned[file]) {
        rises.push(`${check.id}: ${file} rose from ${pinned[file]} to ${hits}. A second copy landed in a file that already had one.`)
      }
    }
    for (const [file, count] of Object.entries(pinned)) {
      const now = found[file] ?? 0
      if (now < count) result.notes.push(`${check.id}: ${file} fell from ${count} to ${now}.`)
    }
  }
  return result
}

/**
 * `--measure` (npm run ratchets:measure): a warnOnRise concern takes its measured counts; a strict
 * one keeps its pinned files, each lowered to the measured count (dropped at 0), and never gains a
 * file or a higher count. Concerns the scan does not measure are kept as they are.
 */
export function measuredConcernChecks(measured, allowlist, policy = NO_POLICY) {
  const warnOnRise = new Set(policy.warnOnRise ?? [])
  const checks = { ...(allowlist.checks ?? {}) }
  for (const [id, found] of Object.entries(measured)) {
    if (warnOnRise.has(id)) { checks[id] = found; continue }
    checks[id] = Object.fromEntries(Object.entries(checks[id] ?? {})
      .map(([file, pinned]) => [file, Math.min(pinned, found[file] ?? 0)])
      .filter(([, count]) => count > 0))
  }
  return checks
}

export function concernProblems(measured, allowlist, policy) {
  return evaluateConcerns(measured, allowlist, policy).problems
}

const retiredNameExtensions = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.swift', '.py',
  '.json', '.yaml', '.yml', '.md', '.html', '.toml', '.css', '.txt', '.sh',
  '.plist', '.xml', '.sql', '.snap', '.gitignore', '.gitattributes', '.npmrc', '.editorconfig',
])


function nextCamelWord(rest) {
  const match = /^[A-Z][a-z0-9]*/u.exec(rest)
  return match ? match[0] : ''
}

function previousIdentWord(text, index) {
  let cursor = index - 1
  while (cursor >= 0 && /[a-z0-9]/u.test(text[cursor])) cursor -= 1
  if (cursor >= 0 && /[A-Z]/u.test(text[cursor])) return text.slice(cursor, index)
  const start = cursor + 1
  return start < index ? text.slice(start, index) : ''
}

function roleNamesKind(word, roles) {
  if (!word) return false
  if (roles.includes(word)) return true
  return word.endsWith('s') && roles.includes(word.slice(0, -1))
}

/** A folder token followed by a file, an id, or the end of a path mention. Prose like schedule/run is not a path. */
function retiredPathTail(after) {
  if (after.length === 0 || /^[\s'"`),;:\]}>]/u.test(after)) return true
  const segment = after.split(/[/\s'"`),;:\]>]/u)[0]
  if (!segment) return true
  return segment.includes('.') || segment.includes('<') || segment.includes('%') || segment.startsWith('*')
}

function lineNumberAt(text, index) {
  let line = 1
  for (let cursor = 0; cursor < index; cursor += 1) if (text.charCodeAt(cursor) === 10) line += 1
  return line
}

function parseRetiredNames(allowlist) {
  const block = allowlist.checks?.['retired-names']
  if (block === undefined) return { ok: true, configured: false }
  if (!block || typeof block !== 'object' || Array.isArray(block)) {
    return { ok: false, problems: ['retired-names: checks.retired-names must be an object with path, prefix and stem lists.'] }
  }
  const { path, prefix, stem } = block
  const ordinary = block.ordinary ?? []
  if (!Array.isArray(path) || !Array.isArray(prefix) || !Array.isArray(stem) || !Array.isArray(ordinary)
    || path.some((entry) => typeof entry !== 'string')
    || prefix.some((entry) => typeof entry !== 'string')
    || ordinary.some((entry) => typeof entry !== 'string')) {
    return { ok: false, problems: ['retired-names: path, prefix and ordinary must be lists of strings, and stem a list of {text, roles}.'] }
  }
  for (const entry of stem) {
    if (!entry || typeof entry.text !== 'string' || !Array.isArray(entry.roles) || entry.roles.some((role) => typeof role !== 'string')) {
      return { ok: false, problems: ['retired-names: each stem needs a text and a roles list.'] }
    }
  }
  const retainedResult = parseRetainedProofs(block.retained)
  if (!retainedResult.ok) return retainedResult
  return { ok: true, configured: true, path, prefix, stem, ordinary: new Set(ordinary), retained: retainedResult.retained }
}

function parseRetainedProofs(retained) {
  if (retained === undefined) return { ok: true, retained: null }
  if (!Array.isArray(retained)) return { ok: false, problems: ['retired-names: retained must be a list of {file, form, token, count}.'] }
  const proofs = []
  const seen = new Set()
  for (const entry of retained) {
    if (!entry || typeof entry.file !== 'string' || typeof entry.form !== 'string' || typeof entry.token !== 'string' || !Number.isInteger(entry.count) || entry.count < 1) {
      return { ok: false, problems: ['retired-names: each retained proof needs a file, form, token and a count of at least 1.'] }
    }
    const key = `${entry.file}\0${entry.form}\0${entry.token}`
    if (seen.has(key)) return { ok: false, problems: [`retired-names: duplicate retained proof ${entry.file} ${entry.form} ${entry.token}.`] }
    seen.add(key)
    proofs.push(entry)
  }
  return { ok: true, retained: proofs }
}

function retiredTokenSites(text, spec) {
  const found = []
  for (const folder of spec.path) {
    const re = new RegExp(`(^|[^A-Za-z0-9_])${escapeRegExp(folder)}/`, 'gu')
    for (const match of text.matchAll(re)) {
      const index = match.index + match[1].length
      if (!retiredPathTail(text.slice(index + folder.length + 1))) continue
      found.push({ index, token: `${folder}/`, form: 'folder' })
    }
  }
  for (const token of spec.prefix) {
    const idPrefix = token.endsWith('_')
    const boundary = idPrefix ? '(?<![A-Za-z0-9_.])' : '(?<![A-Za-z0-9_])'
    const re = new RegExp(`${boundary}${escapeRegExp(token)}`, 'gu')
    for (const match of text.matchAll(re)) {
      const word = idPrefix ? (text.slice(match.index).match(/^[A-Za-z0-9_]+/u)?.[0] ?? token) : token
      if (idPrefix && spec.ordinary.has(word)) continue
      found.push({ index: match.index, token: word, form: idPrefix ? 'id prefix' : 'prefix' })
    }
  }
  for (const entry of spec.stem) {
    const bare = entry.roles.length === 0
    const re = new RegExp(escapeRegExp(entry.text), 'gu')
    for (const match of text.matchAll(re)) {
      const index = match.index
      const prev = index === 0 ? '' : text[index - 1]
      const identStart = index === 0 || /[^A-Za-z0-9]/u.test(prev)
      const camel = /[a-z]/u.test(prev) && /[A-Z]/u.test(entry.text[0] ?? '')
      if (!identStart && !camel) continue
      // `listPageRows` / `ListPageRow` is a page of list rows, not the paper kind.
      if (camel && previousIdentWord(text, index).toLowerCase() === 'list') continue
      const rest = text.slice(index + entry.text.length)
      if (!bare && !roleNamesKind(nextCamelWord(rest), entry.roles)) continue
      const ident = text.slice(index).match(/^[A-Za-z0-9_]+/u)?.[0] ?? entry.text
      found.push({ index, token: ident, form: 'stem' })
    }
  }
  return found
}

/**
 * Retired paper (page/pages) and routine (schedule) names. The token list is
 * checks.retired-names; that allowlist file is the only exempt location.
 */
export function retiredNamesProblems(root, allowlist, allowlistPath = defaultAllowlist) {
  const spec = parseRetiredNames(allowlist)
  if (!spec.ok) return spec.problems
  if (!spec.configured) return []
  const exemptRel = relative(root, allowlistPath).split('\\').join('/')
  const exempt = exemptRel && !exemptRel.startsWith('..') ? exemptRel : ''
  const problems = []
  const hits = []
  for (const file of walkRepoFiles(root, ['.'], { extensions: retiredNameExtensions })) {
    if (file.rel === exempt) continue
    const segments = file.rel.split('/')
    for (const folder of spec.path) {
      if (segments.includes(folder)) problems.push(`retired-names: ${file.rel} is under retired folder ${folder}/.`)
    }
    let text
    try {
      text = readFileSync(file.path, 'utf8')
    } catch {
      // best-effort: a file that cannot be read is skipped
      continue
    }
    if (text.includes('\0')) continue
    const seen = new Set()
    for (const hit of retiredTokenSites(text, spec)) {
      const line = lineNumberAt(text, hit.index)
      const key = `${line}:${hit.form}:${hit.token}`
      if (seen.has(key)) continue
      seen.add(key)
      hits.push({ file: file.rel, line, form: hit.form, token: hit.token })
    }
  }
  return [...problems, ...retainedProofProblems(hits, spec.retained)]
}

function retainedProofProblems(hits, retained) {
  if (!retained) return hits.map((hit) => `retired-names: ${hit.file}:${hit.line} retired ${hit.form} ${hit.token}.`)
  const actual = new Map()
  for (const hit of hits) {
    const key = `${hit.file}\0${hit.form}\0${hit.token}`
    const group = actual.get(key) ?? { ...hit, lines: [] }
    group.lines.push(hit.line)
    actual.set(key, group)
  }
  const expected = new Map(retained.map((entry) => [`${entry.file}\0${entry.form}\0${entry.token}`, entry]))
  const problems = []
  for (const [key, group] of actual) {
    const entry = expected.get(key)
    if (!entry) {
      for (const line of group.lines) problems.push(`retired-names: ${group.file}:${line} retired ${group.form} ${group.token}.`)
    } else if (group.lines.length !== entry.count) {
      problems.push(`retired-names: ${group.file} retained ${group.form} ${group.token} is ${group.lines.length} (required ${entry.count}).`)
    }
  }
  for (const [key, entry] of expected) {
    if (!actual.has(key)) problems.push(`retired-names: ${entry.file} retained ${entry.form} ${entry.token} is 0 (required ${entry.count}).`)
  }
  return problems
}

/** Reads config/concern-owner-policy.json; every warnOnRise name must be a hit-count concern. */
export function readConcernPolicy(path = defaultPolicy) {
  const policy = JSON.parse(readFileSync(path, 'utf8'))
  const ids = new Set(concernChecks.map((check) => check.id))
  if (!Array.isArray(policy.warnOnRise)) throw new Error(`${path}: warnOnRise must be a list of concern ids`)
  const unknown = policy.warnOnRise.filter((id) => !ids.has(id))
  if (unknown.length) throw new Error(`${path}: warnOnRise names unknown concerns: ${unknown.join(', ')}`)
  return policy
}

export function parseConcernArgs(argv) {
  const options = { root: repo, allowlist: defaultAllowlist, policy: defaultPolicy, write: false, measure: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--write') options.write = true
    else if (arg === '--measure') options.measure = true
    else if (arg === '--root') options.root = resolve(argv[++index] ?? '')
    else if (arg === '--allowlist') options.allowlist = resolve(argv[++index] ?? '')
    else if (arg === '--policy') options.policy = resolve(argv[++index] ?? '')
    else {
      console.error(`concern-owners: unknown argument ${arg}`)
      process.exit(64)
    }
  }
  return options
}

function readAllowlist(path) {
  if (!existsSync(path)) return { checks: {} }
  return JSON.parse(readFileSync(path, 'utf8'))
}

export function runConcernOwners(options) {
  const measured = scanConcerns(options.root)
  const existing = readAllowlist(options.allowlist)
  if (options.write || options.measure) {
    const checks = options.measure ? measuredConcernChecks(measured, existing, readConcernPolicy(options.policy)) : { ...measured }
    for (const [id, value] of Object.entries(existing.checks ?? {})) {
      if (!(id in checks)) checks[id] = value
    }
    const body = {
      $comment: 'Pinned hit counts for scripts/check-concern-owners.mjs. A file that is absent here, or a higher count, fails the gate (only warns for a concern in warnOnRise in config/concern-owner-policy.json); a lower count only prints a note. Shrink a concern to its owner when that owner lands. swallowed-catch-cleanup, vault-gitignore-source, dependency-min-versions, install-scripts-allowlist and retired-names are not hit counts; --write keeps them. Regenerate with: node scripts/check-concern-owners.mjs --write',
      checks,
    }
    writeFileSync(options.allowlist, `${JSON.stringify(body, null, 2)}\n`)
    const files = Object.values(measured).reduce((sum, check) => sum + Object.keys(check).length, 0)
    console.log(`wrote ${options.allowlist} (${files} file pins)`)
    return 0
  }
  const { problems: countProblems, warnings, notes } = evaluateConcerns(measured, existing, readConcernPolicy(options.policy))
  for (const note of notes) console.log(`note: ${note}`)
  if (notes.length) console.log('note: run node scripts/check-concern-owners.mjs --write to lower the pins.')
  for (const warning of warnings) console.warn(`warning (warn-only, config/concern-owner-policy.json): ${warning}`)
  const problems = [
    ...countProblems,
    ...swallowedCatchCleanupProblems(options.root, existing),
    ...vaultGitignoreSourceProblems(options.root),
    ...dependencyMinVersionProblems(options.root, existing),
    ...installScriptProblems(options.root, existing),
    ...thirdPartyNoticeProblems(options.root),
    ...mockExportKeyProblems(options.root, [...concernScanFiles(options.root, mockSourceExtensions)].map(({ path }) => path)),
    ...errorClassConsumedProblems([...concernScanFiles(options.root, errorClassExtensions)]),
    ...retiredNamesProblems(options.root, existing, options.allowlist),
  ]
  if (problems.length) {
    console.error(problems.join('\n'))
    console.error(`\n${problems.length} concern-owner problem${problems.length === 1 ? '' : 's'}`)
    return 1
  }
  console.log(`concern owners: ${concernChecks.map((check) => check.id).join(', ')}, accelerator-unique, swallowed-catch-cleanup, vault-gitignore-source, dependency-min-versions, install-scripts-allowlist, mock-export-keys, error-class-consumed, retired-names match the pinned counts`)
  return 0
}

const invoked = import.meta.main
if (invoked) process.exit(runConcernOwners(parseConcernArgs(process.argv.slice(2))))
