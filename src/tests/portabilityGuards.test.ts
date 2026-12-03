// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readScannedFiles, repoRoot } from './sourceFileScanner'
import { pushToMapList } from '../domain/mapList'
import { at } from '../test/at';

// PORT-1 (docs/technical-guide.md#architecture-principles): the desktop's index service and
// main-process infrastructure stay portable (Windows-ready; Windows itself is not shipped):
// plain Electron and Node, vault-relative `/` paths in every index row and index/queue
// payload, no replacing or deleting a file another connection may hold open (index files are
// versioned), and no macOS-only shell tool in shared main-process code without a platform
// guard. Each check below is a pure function over the files, run on the repo and on a seeded
// violation (so a check that can no longer fail fails here).

type SourceFile = { relativePath: string; text: string }

const ts = new Set(['.ts', '.tsx', '.mjs'])
const isTest = (path: string) => /\.(?:test|prop\.test|chaos\.test)\.[cm]?[jt]sx?$/u.test(path) || path.includes('/test/') || path.includes('/testFixtures/') || path.includes('/chaos/')

async function sources(roots: string[]) {
  return (await readScannedFiles(roots, { sourceExtensions: ts })).filter((file) => !isTest(file.relativePath))
}

function source(relativePath: string): SourceFile {
  return { relativePath, text: readFileSync(join(repoRoot, relativePath), 'utf8') }
}

/** Code lines only (comment lines dropped), with their 1-based line numbers. */
function codeLines(text: string) {
  return text.split('\n').map((line, index) => ({ line, number: index + 1 })).filter(({ line }) => !/^\s*(?:\/\/|\/\*|\*)/u.test(line))
}

/**
 * The top-level declaration each line sits in: a block starts at a column-0 `function`,
 * `const`, `class` or other statement and runs to the next one.
 */
function topLevelBlocks(text: string) {
  const blocks: Array<{ name: string; start: number; lines: string[] }> = []
  for (const [index, line] of text.split('\n').entries()) {
    if (/^[A-Za-z]/u.test(line) || blocks.length === 0) {
      const declared = /^(?:export )?(?:default )?(?:async )?(?:function\*? (\w+)|(?:const|let|class) (\w+))/u.exec(line)
      const handler = /^ipcMain\.(?:handle|on)\(\s*['"]([^'"]+)['"]/u.exec(line)
      blocks.push({ name: declared?.[1] ?? declared?.[2] ?? (handler ? `ipc:${handler[1]}` : `<statement:${index + 1}>`), start: index + 1, lines: [] })
    }
    blocks.at(-1)!.lines.push(line)
  }
  return blocks
}

function blockAt(text: string, lineNumber: number) {
  return topLevelBlocks(text).filter((block) => block.start <= lineNumber).at(-1)!
}

// ─── No native Node module ───────────────────────────────────────────────────────────────

type LockPackage = { dev?: boolean; hasInstallScript?: boolean; gypfile?: boolean; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }

/** Native-addon markers in a package: an install script, a gyp file, or an addon loader dependency. */
const addonLoaders = ['bindings', 'node-gyp-build', 'prebuild-install', 'node-addon-api', 'nan', '@mapbox/node-pre-gyp', 'node-pre-gyp']

/**
 * The packages of the production dependency tree (package-lock entries not marked `dev`)
 * that build or load a native addon. A package that only ships a prebuilt `.node` without
 * any of these markers is caught by the binding.gyp/`.node` check on disk below.
 */
function nativeProductionPackages(lock: { packages: Record<string, LockPackage> }, exists: (path: string) => boolean = () => false) {
  const native: string[] = []
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || entry.dev) continue
    const deps = { ...entry.dependencies, ...entry.optionalDependencies }
    if (entry.hasInstallScript || entry.gypfile || addonLoaders.some((loader) => loader in deps) || exists(`${path}/binding.gyp`)) native.push(path.replace(/^node_modules\//u, ''))
  }
  return native.sort()
}

/** Bare (package) imports of `files`, by package name. */
function packageImports(files: SourceFile[]) {
  const found = new Map<string, string[]>()
  for (const file of files) {
    // Type-only imports are erased from the bundle and don't count.
    const text = file.text.replace(/^import\s+type\s[^;\n]*?from\s+['"][^'"]+['"]/gmu, '')
    const patterns = [
      /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\(\s*|^import\s+)['"]([^'".][^'"]*)['"]/gmu,
      /\bcreateRequire\s*\([^)]*\)\s*\(\s*['"]([^'".][^'"]*)['"]/gu,
    ]
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        const specifier = at(match, 1)
        if (specifier.startsWith('node:')) continue
        const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]
        pushToMapList(found, name, file.relativePath)
      }
    }
  }
  return found
}

/**
 * Production packages allowed to be native. A native module ties the main process and
 * the index service to one platform's prebuilt binaries (and to rebuilds per Electron ABI).
 * koffi is the Copilot SDK's FFI. It ships prebuilds for each desktop OS and is loaded
 * on first use: a Mac coding-agent run (electron/codingAgentDrive.ts) and the repo
 * process start time (electron/processStartTime.ts). The index service does not
 * import it. PORT-1 Known gap.
 */
const nativeModuleAllowlist: Record<string, string> = {
  koffi: 'FFI prebuilds per desktop OS; loaded on first use by the coding-agent drive and the process start time (PORT-1 Known gap)',
}

/** The packages Electron main, the index service and its threads may import (node: builtins aside). */
const electronPackageAllowlist: Record<string, string> = {
  electron: 'the platform itself',
  // The logger package, spelled in parts: SEC-7's guard (src/tests/loggingPolicy.test.ts) lets
  // only electron/logger.ts name it.
  [['electron', 'log'].join('-')]: 'pure-JS logger behind the redacting wrapper (SEC-7)',
  '@anthropic-ai/claude-agent-sdk': 'Claude Code, dynamic import, refused off macOS (electron/codingAgentDrive.ts)',
  '@github/copilot-sdk': 'GitHub Copilot, dynamic import, refused off macOS; depends on koffi',
  '@openai/codex-sdk': 'OpenAI Codex, dynamic import, refused off macOS (electron/codingAgentDrive.ts)',
  koffi: 'proc_pidinfo on darwin; required inside the start-time read, not at startup (electron/processStartTime.ts)',
  tar: 'node-tar, pure JS: the vault .git backup tar in-process on every platform (R13, electron/gitRepoTar.ts)',
}

// ─── Vault-relative `/` paths in index and queue payloads ────────────────────────────────

/**
 * The files that build index rows, index-service messages and queue change events. Their
 * vault-file paths are vault-relative with `/`: they may not build paths with node:path,
 * except the listed names for file-system paths that never enter a payload.
 */
const payloadRoots = ['electron/indexService', 'src/services/deviceIndex']
const payloadFiles = [
  'electron/indexServiceHost.ts',
  'electron/vaultWriteQueue.ts',
  'electron/vaultGitCatchUp.ts',
  'src/app/syncReportedVaultChanges.ts',
  'src/domain/vaultChangeEvents.ts',
  'src/services/readModel/indexPaths.ts',
]
const payloadPathImports: Record<string, string[]> = {
  // The worker entry files beside the service's own bundle (out/main/, inside app.asar).
  'electron/indexService/indexServiceMain.ts': ['dirname', 'join'],
  // The index files in the service's folder (userData).
  'electron/indexService/indexService.ts': ['join'],
  // Absolute paths the writer reads. `join` builds the filesystem step; the walk then uses `/`
  // (nodePlatform.slashPath). Rows take `vaultRelativeIndexPath`.
  'src/services/deviceIndex/nodePlatform.ts': ['join'],
}

/** `file → names` imported from node:path (or `*` for a namespace, default or require import). */
function nodePathImports(files: SourceFile[]) {
  const found: Record<string, string[]> = {}
  for (const file of files) {
    const names: string[] = []
    for (const match of file.text.matchAll(/import\s+(type\s+)?([^'";]*?)\s+from\s+['"](?:node:)?path(?:\/(?:posix|win32))?['"]/gu)) {
      if (match[1]) continue
      const named = /\{([^}]*)\}/u.exec(at(match, 2))?.[1]
      if (named) names.push(...named.split(',').map((part) => part.trim()).filter((part) => part && !part.startsWith('type ')).map((part) => at(part.split(/\s+as\s+/u), 0)))
      if (at(match, 2).replace(/\{[^}]*\}/u, '').replace(/,/gu, '').trim()) names.push('*')
    }
    if (/require\(\s*['"](?:node:)?path['"]\s*\)/u.test(file.text)) names.push('*')
    if (names.length > 0) found[file.relativePath] = [...new Set(names)].sort()
  }
  return found
}

// ─── Index files are never replaced or deleted while open ────────────────────────────────

/** Files that own the device index files (the service, its threads, the shared writer and readers). */
const indexOwnerRoots = ['electron/indexService', 'src/services/deviceIndex']
const indexOwnerFiles = ['src/services/readModel/nodeSqliteConnection.ts']
const indexFileNaming = /\bindexFileName\(|\bindexFileVersion\(|\bdeviceIndexStoreFiles\b|\busageFileName\(|\bembeddingsStoreFileName\b|['"`]index-v|['"`]usage-v/u
const replaceCalls = /\b(?:rename|renameSync|copyFile|copyFileSync|cp|cpSync|link|linkSync|symlink|symlinkSync|writeFile|writeFileSync|truncate|truncateSync)\(/u
const deleteCalls = /\b(?:rm|rmSync|unlink|unlinkSync|rmdir|rmdirSync)\(/u

/** Problems: index-file naming outside the owners, a replace in an owner, a delete outside `removeIndexFile`. */
function indexFileProblems(all: SourceFile[], owners: ReadonlySet<string>) {
  const problems: string[] = []
  for (const file of all) {
    const lines = codeLines(file.text)
    if (!owners.has(file.relativePath)) {
      for (const { line, number } of lines) if (indexFileNaming.test(line)) problems.push(`${file.relativePath}:${number} names a device index file outside its owners`)
      continue
    }
    for (const { line, number } of lines) {
      if (replaceCalls.test(line)) problems.push(`${file.relativePath}:${number} replaces or rewrites a file in the index owner`)
      if (deleteCalls.test(line) && blockAt(file.text, number).name !== 'removeIndexFile') problems.push(`${file.relativePath}:${number} deletes a file outside removeIndexFile`)
    }
  }
  return problems
}

/**
 * The only two deletions of an index file: a current-version file with a damaged schema stamp
 * before the writer (or any reader) opens it, and the older versions once every reader moved
 * to the new file. Nothing replaces an index file in place (STORE-7: a schema change is a new file).
 */
const removeIndexFileCalls = [
  /if \(existsSync\(file\) && holdsOtherSchema\(file, version\)\) removeIndexFile\(file\)/u,
  /await dispatcher\.switchReaders\(file\)\n[\s\S]*?for \(const entry of olderIndexFiles\(options\.folder, version\)\) removeIndexFile\(entry\.path\)/u,
]

// ─── macOS-only shell tools ──────────────────────────────────────────────────────────────

const macOnlyTools = new Set([
  'afplay', 'brew', 'caffeinate', 'codesign', 'defaults', 'diskutil', 'ditto', 'dns-sd', 'fdesetup', 'hdiutil', 'ioreg', 'launchctl',
  'lsof', 'mdfind', 'mdls', 'networksetup', 'open', 'osascript', 'pkill', 'pgrep', 'pluginkit', 'plutil', 'pmset', 'ps', 'say',
  'screencapture', 'scutil', 'security', 'sips', 'spctl', 'sw_vers', 'sysctl', 'systemsetup', 'tccutil', 'tmutil', 'xattr', 'xcodebuild',
  'xcrun', 'xcode-select',
])
const commandCall = /\b(?:runCommand|spawn|spawnSync|execFile|execFileSync|exec|execSync)\(\s*['"`]([^'"`\s]+)['"`]/gu
const absoluteTool = /['"`]\/(?:usr\/)?s?bin\/([A-Za-z0-9_-]+)['"`]/gu
const platformCheck = /\bprocess\.platform\b|\bhostPlatform\s*\(\s*\)|\bplatform\s*[!=]==?\s*['"](?:darwin|win32)['"]/u

/** `file#block#tool` for each call of a macOS-only tool (by name, or by an absolute /usr/bin path). */
function macOnlyToolCalls(files: SourceFile[]) {
  const calls: Array<{ key: string; file: SourceFile; block: string }> = []
  for (const file of files) {
    // Linux and Windows platform owners name their own tool paths. They are not shared code.
    if (file.relativePath.startsWith('electron/platform/linux/') || file.relativePath.startsWith('electron/platform/win32/')) continue
    for (const { line, number } of codeLines(file.text)) {
      const tools = new Set([...[...line.matchAll(commandCall)].map((match) => at(match, 1).split('/').pop()!).filter((tool) => macOnlyTools.has(tool)), ...[...line.matchAll(absoluteTool)].map((match) => match[1])])
      for (const tool of tools) {
        const block = blockAt(file.text, number).name
        calls.push({ key: `${file.relativePath}#${block}#${tool}`, file, block })
      }
    }
  }
  return calls
}

/**
 * Every macOS-only tool shared main-process code runs, by file, top-level function and tool.
 * `platform:` — the function checks the platform before it (verified: its body has a platform
 * check); `soft:` — it can run elsewhere and fails soft (a reported failure or a fallback,
 * never a crash or a wrong answer; reviewed). A new call fails here until it is listed.
 */
const macOnlyToolAllowlist: Record<string, string> = {
  'electron/platform/cloneFiles.ts#cloneFilesWithCp#cp': 'platform: clonefile(2) through cp -c; other platforms get a named reason and the caller copies',
  'electron/main.ts#macShareExtensionStatus#pluginkit': 'platform: Mac share extensions',
  'electron/claudeSetupToken.ts#claudeSetupTokenLaunch#true': 'platform: BROWSER=/usr/bin/true for `claude setup-token` on the Mac helper\'s pty stage; other hosts throw',
  'electron/components/externalTools.ts#externalTools#git': 'soft: a read-only registry row; the one probe answers null when git does not run',
  'electron/main.ts#openMacShareExtensionSettings#open': 'soft: allowFailure, answers ok: false (reached only from the darwin-checked installer)',
  'electron/main.ts#openMacShareExtensionInstaller#pluginkit': 'platform: Mac share extensions',
  'electron/main.ts#restartOllamaApp#osascript': 'platform: restarts the Ollama Mac app',
  'electron/main.ts#restartOllamaApp#open': 'platform: restarts the Ollama Mac app',
  'electron/main.ts#restartOllamaApp#brew': 'platform: restarts the Ollama Mac app',
  'electron/main.ts#openSafariExtensionInstallFlow#xcrun': 'platform: Safari extension build',
  'electron/main.ts#openBrowserExtensionTarget#open': 'platform: the Chrome branch checks darwin; the Safari branch (Safari is Mac-only) fails soft with allowFailure',
  'electron/main.ts#runOsascript#osascript': 'soft: a spawn error or a timeout rejects; runAppleScript and runJxa have callers that answer ok: false, and the Mac Send to Inbox owner checks darwin before capture',
  'electron/appIpc.ts#registerAppIpc#open': 'platform: FileVault settings (the handler checks darwin first)',
  'electron/appIpc.ts#registerAppIpc#scutil': 'soft: a failed scutil falls back to the host name',
  'electron/processSupervisor.ts#armExitWatchdog#sh': 'platform: POSIX only; win32 answers false before the spawn',
  'electron/securityPosture.ts#createSecurityPostureProbe#fdesetup': 'platform: deps.platform must be darwin',
  'electron/securityPosture.ts#createSecurityPostureProbe#diskutil': 'platform: deps.platform must be darwin',
  'electron/sleepProxyStatus.ts#systemCommandRunner#pmset': 'soft: a spawn error answers "" (no sleep proxy); the Mac LAN helper\'s background sync',
  'electron/sleepProxyStatus.ts#systemCommandRunner#dns-sd': 'soft: a spawn error answers "" (no sleep proxy); the Mac LAN helper\'s background sync',
  'electron/components/pythonRuntime.ts#macPythonArchiveExtract#tar': 'soft: a spawn error fails the install with a ComponentError; macPythonArchiveExtract is the Mac archive owner and other platforms extract with their own tool',
  'electron/downloadQuarantine.ts#quarantineDownload#xattr': 'platform: options.platform (hostPlatform() by default) must be darwin',
  'electron/processSupervisor.ts#readProcessTable#ps': 'soft: a failed ps answers null; the kill deadline uses the kernel table first and falls back to this, signalling only a running child\'s own group when both are unreadable, and the monitor poll keeps waiting',
}

/**
 * A `hostPlatform()` conditional in a file: compared (`===`, `!==`), the test of a ternary, an `if`, `while`
 * or `switch`, negated, or stored in a variable to branch on later. Passing `hostPlatform()` as an argument
 * to a capability owner (`macShareExtensionSupported(hostPlatform())`) is the allowed form.
 */
const hostPlatformConditional = /\bhostPlatform\s*\(\s*\)\s*(?:[!=]==?|\?)|[!=]==?\s*hostPlatform\s*\(\s*\)|\b(?:if|while|switch)\s*\(\s*!*\s*hostPlatform\s*\(\s*\)\s*\)|!\s*hostPlatform\s*\(\s*\)|(?:&&|\|\||\?\?)\s*hostPlatform\s*\(\s*\)\s*(?:\)|&&|\|\||\?)|\b(?:const|let|var)\s+\w+\s*=\s*hostPlatform\s*\(\s*\)/u

function hostPlatformConditionals(file: SourceFile) {
  return codeLines(file.text).filter(({ line }) => hostPlatformConditional.test(line)).map(({ line, number }) => `${file.relativePath}:${number}: ${line.trim()}: ask a named capability in electron/platform/desktopCapabilities.ts (pass hostPlatform() to it) instead of branching on the platform`)
}

function macOnlyToolProblems(files: SourceFile[], allowlist: Record<string, string>) {
  const problems: string[] = []
  const calls = macOnlyToolCalls(files)
  for (const call of calls) {
    const reason = allowlist[call.key]
    if (!reason) {
      problems.push(`${call.key}: a macOS-only tool in shared main-process code; guard it with a platform check (or make it fail soft) and list it in macOnlyToolAllowlist`)
      continue
    }
    if (reason.startsWith('platform:')) {
      const body = topLevelBlocks(call.file.text).find((block) => block.name === call.block)?.lines.join('\n') ?? ''
      if (!platformCheck.test(body)) problems.push(`${call.key}: listed as platform-guarded, but ${call.block} has no platform check`)
    }
  }
  const seen = new Set(calls.map((call) => call.key))
  for (const key of Object.keys(allowlist)) if (!seen.has(key)) problems.push(`${key}: listed in macOnlyToolAllowlist but no longer called; remove the entry`)
  return problems
}

// ─────────────────────────────────────────────────────────────────────────────────────────

describe('main-process infrastructure stays portable (PORT-1)', () => {
  it('ships no native Node module in the production dependency tree', () => {
    const lock = JSON.parse(readFileSync(join(repoRoot, 'package-lock.json'), 'utf8')) as { packages: Record<string, LockPackage> }
    const native = nativeProductionPackages(lock, (path) => existsSync(join(repoRoot, path)))
    expect(native.filter((name) => !(name in nativeModuleAllowlist))).toEqual([])
    // A seeded native package is caught (install script, addon loader, gyp file).
    expect(nativeProductionPackages({ packages: {
      '': {},
      'node_modules/fast-native': { hasInstallScript: true },
      'node_modules/loads-addon': { dependencies: { 'node-gyp-build': '^4' } },
      'node_modules/gyp-only': { gypfile: true },
      'node_modules/dev-native': { dev: true, hasInstallScript: true },
    } })).toEqual(['fast-native', 'gyp-only', 'loads-addon'])
  })

  it('imports only listed packages from Electron main, the index service and its threads', async () => {
    const imports = packageImports(await sources(['electron']))
    expect([...imports.keys()].filter((name) => !(name in electronPackageAllowlist)).sort()).toEqual([])
    expect([...packageImports([{ relativePath: 'electron/seeded.ts', text: "import Database from 'better-sqlite3'\n" }]).keys()]).toEqual(['better-sqlite3'])
  })

  it('builds no node:path strings in index and queue payloads (vault-relative `/` paths only)', async () => {
    const files = [...await sources(payloadRoots), ...payloadFiles.map(source)]
    expect(files.length).toBeGreaterThan(payloadFiles.length)
    expect(nodePathImports(files)).toEqual(payloadPathImports)
    // Main names a queue path through the one normaliser (electron/vaultRelativePath.ts, pinned
    // on Windows-style input by electron/vaultRelativePath.test.ts), and feeds the index service
    // only queue paths and a sync report's relative paths.
    const main = source('electron/main.ts').text
    expect(main).toMatch(/function vaultQueuePath\(root: string, trustedPath: string\) \{\n\s+return relativeVaultMutationPath\(root, trustedPath\)\n\}/u)
    expect(main).toMatch(/indexServiceHost\.queueChanged\(root, change\.path, change\.event\)/u)
    expect(main).toMatch(/indexServiceHost\.syncChanged\(root, changes\.map\(\(change\) => \(\{ path: change\.relativePath,/u)
    // Main builds no payload path with node:path `relative`.
    expect(codeLines(main).filter(({ line }) => /(?<![\w.])relative\(/u.test(line))).toEqual([])
    // A seeded payload file that builds a path with node:path is caught.
    expect(nodePathImports([{ relativePath: 'electron/indexServiceHost.ts', text: "import { relative } from 'node:path'\n" }])).toEqual({ 'electron/indexServiceHost.ts': ['relative'] })
    expect(nodePathImports([{ relativePath: 'x.ts', text: "import path from 'node:path'\n" }])).toEqual({ 'x.ts': ['*'] })
  })

  it('never replaces an index file, and deletes one only when no connection holds it', async () => {
    const owners = [...await sources(indexOwnerRoots), ...indexOwnerFiles.map(source)]
    const all = await sources(['electron', 'src'])
    expect(indexFileProblems(all, new Set(owners.map((file) => file.relativePath)))).toEqual([])
    const service = source('electron/indexService/indexService.ts').text
    expect(codeLines(service).filter(({ line }) => /\bremoveIndexFile\(/u.test(line) && !/function removeIndexFile/u.test(line))).toHaveLength(removeIndexFileCalls.length)
    for (const call of removeIndexFileCalls) expect(service).toMatch(call)
    // Seeded: a temp-file-and-rename over the index file, a delete outside removeIndexFile, and
    // a main-side file that names the index file.
    const seeded = [
      { relativePath: 'electron/indexService/indexService.ts', text: 'function swap(file: string) {\n  renameSync(`${file}.tmp`, file)\n  rmSync(file)\n}\n' },
      { relativePath: 'electron/main.ts', text: "const file = join(app.getPath('userData'), indexFileName(9))\n" },
    ]
    expect(indexFileProblems(seeded, new Set(['electron/indexService/indexService.ts']))).toEqual([
      'electron/indexService/indexService.ts:2 replaces or rewrites a file in the index owner',
      'electron/indexService/indexService.ts:3 deletes a file outside removeIndexFile',
      'electron/main.ts:1 names a device index file outside its owners',
    ])
  })

  it('runs no macOS-only shell tool in shared main-process code without a platform guard', async () => {
    expect(macOnlyToolProblems(await sources(['electron']), macOnlyToolAllowlist)).toEqual([])
    // Seeded: an unlisted tool, and a "platform" entry whose function has no platform check.
    const seeded = { relativePath: 'electron/seeded.ts', text: "function readDefaults() {\n  return runCommand('defaults', ['read'])\n}\nfunction wake() {\n  spawn('/usr/bin/caffeinate', [])\n}\n" }
    expect(macOnlyToolProblems([seeded], { 'electron/seeded.ts#wake#caffeinate': 'platform: keeps the Mac awake' })).toEqual([
      'electron/seeded.ts#readDefaults#defaults: a macOS-only tool in shared main-process code; guard it with a platform check (or make it fail soft) and list it in macOnlyToolAllowlist',
      'electron/seeded.ts#wake#caffeinate: listed as platform-guarded, but wake has no platform check',
    ])
  })

  it('keeps electron/main.ts free of hostPlatform() conditionals (platform branches live in desktopCapabilities)', () => {
    expect(hostPlatformConditionals(source('electron/main.ts'))).toEqual([])
    const seeded = (text: string) => hostPlatformConditionals({ relativePath: 'electron/seeded.ts', text }).length
    for (const bad of ["if (hostPlatform() === 'darwin') go()", "const mac = hostPlatform() !== 'win32'", "const x = hostPlatform() ? 1 : 2", "switch (hostPlatform()) {", "if (!hostPlatform()) return", "if ('darwin' === hostPlatform()) go()", 'const p = hostPlatform()']) expect(seeded(bad), bad).toBe(1)
    for (const ok of ['if (macShareExtensionSupported(hostPlatform())) go()', 'platform: hostPlatform(),', "// hostPlatform() === 'darwin'", 'return trayIconPolicy(hostPlatform())']) expect(seeded(ok), ok).toBe(0)
  })
})
