// One-shot (item 52): split PlatformApi into a core and YAML capability groups,
// delete the duplicate PoutineApi, and move platformApi()?. call sites off that pattern.
// Dry run is the default. Apply with --apply.
import { readFileSync, writeFileSync } from 'node:fs'
import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { splitLines } from '../../lib/splitLines.mjs'

const apply = process.argv.includes('--apply')
const root = process.cwd()

const coreNames = new Set(`
appSettingsRecovery appendFile chooseVault confirmDestructive deleteFile deviceIdentity
fetchRemoteImage fileBatch fileExists flushVaultGitCommits gitHistory indexServiceIndexed
indexServiceVaultReady indexedCopyOriginal keepChatsLocal listChatFiles listFiles listMarkdown
moveFile notify objectGitHistory objectGitRestoreStatus objectGitVersion onAppSettingsChanged
onVaultChanged onVaultCommitHealth onVaultReadErrors onVaultReplaced openPermissionSettings
openVaultFileExternally pathExists pickAttachmentFile pickVaultFolder readAppSettings
readBinaryFile readFile readFileTail rebuildVaultInIndexService requestNotificationPermission
resetViewState restoreObjectGitVersion retryVaultCommits saveWindowMountedVaults
saveWindowTabLayout unwatchVault vaultCommitHealth watchVault writeAppSettings
writeAppSettingsEntries writeBinaryFile writeFile writeFileIfUnchanged
backupVaultGitRepo cancelBackupOperation clearCustomBackupFolder deleteVaultGitRepoItem
extractVaultGitRepoArchive getBackupFolderInfo gitRepoBackupStatus listVaultGitRepoArchives
onBackupProgress onExtractProgress onRestoreProgress openVaultGitRepoArchive pickBackupFolder
restoreVaultGitRepoArchiveExtract restoreVaultGitRepoArchiveExtractFresh
`.split(/\s+/).filter(Boolean))

const groups = {
  speechCapture: `requestSpeechPermission startAudioTranscriptionRecording stopAudioTranscriptionRecording
    onSpeechAudioLevel startSpeechRecognition stopSpeechRecognition onSpeechRecognitionResult
    onSpeechRecognitionError onSpeechRecordingState pendingSpeechJournal acknowledgeSpeechJournal
    retryRecordedTranscription setListeningKeepAwake`.split(/\s+/),
  speechEngines: `speechHelper transcribeAudio failedTranscriptions retryTranscription
    discardFailedTranscription speechEngineAvailability prepareSpeechEngine`.split(/\s+/),
  lanSync: `listBluetoothPairedDevices clearBluetoothPairedDevices getBluetoothDeviceInfo
    getBluetoothDevicePublicKey lanSyncCommand scanPairingCode lanSyncConfigure lanSyncMountRepo
    lanSyncUnmountRepo onLanSyncEvent lanBackgroundSyncStatus setLanStayAwakeOnPower setLanOpenAtLogin
    onLanBackgroundSyncStatus homeArrivalState setHomeArrivalEnabled setHomeToCurrentLocation
    pairedOllamaRequest cancelPairedOllamaRequest importApnsKey removeApnsKey testApnsPush`.split(/\s+/),
  localInference: `recognizeImageText restartOllama systemMemoryBytes ollamaModelPull ollamaModelPullCancel
    onOllamaModelPullProgress ollamaModelHuggingFaceSource componentFeatureStatus componentsPaneStatus
    componentsInstall componentsCancel componentsCancelAll componentsRemove componentsVerify
    componentsCheckAgain componentsShowInFinder onComponentsChanged componentSourcesStatus
    componentSourceSave componentSourceTest`.split(/\s+/),
  mlx: ['mlx'],
  appleFoundationModels: ['appleFoundationModels'],
  secureKeyStorage: `providerRequestStart providerRequestAbort onProviderEvent providerKeyStatus
    setProviderKey deleteProviderKey testProviderKey reinstallProviderKeys remoteSyncTokenStatus
    setRemoteSyncToken deleteRemoteSyncToken peopleDirectoryTokenStatus setPeopleDirectoryToken
    deletePeopleDirectoryToken peopleDirectoryLookup trackerCredentialStatus setTrackerCredential
    deleteTrackerCredential trackerRequest reportLockState`.split(/\s+/),
  touchId: ['checkBiometricAvailability', 'authenticateWithBiometrics'],
  shareExtension: `macShareExtensionStatus openMacShareExtensionInstaller openMacShareExtensionTarget
    captureSelectionToInbox acknowledgeShare shareExportedFile dragObjectFile exportNote`.split(/\s+/),
  browserClip: `browserExtensionStatus openBrowserExtensionInstaller openBrowserExtensionTarget browserClip`.split(/\s+/),
  safariMailClipping: ['onBrowserReclipped'],
  fileVault: ['securityPosture', 'openFileVaultSettings'],
  sleepProxy: ['checkSleepProxy'],
  sync: `listSyncConflicts resolveHeldSyncDeletion resolveUnrelatedSyncHistory resolveSyncConflict
    resolveSyncConflictGroup promoteSyncConflictCopy discardSyncConflictCopy onSyncConflictEvent
    onCloudDeletionQuestion answerCloudDeletionQuestion onVaultCommitted`.split(/\s+/),
  codingAgentSandbox: `codingAgentStart codingAgentAbort onCodingAgentEvent onCodingAgentTool
    codingAgentToolResult onCodingAgentApproveWrite codingAgentApproveWriteResult setRunMcpServers
    runMcpServerCredentials saveRunMcpServerHeader signInRunMcpServer forgetRunMcpServerCredentials
    agentStart agentAbort onAgentEvent onAgentBridgeRequest agentBridgeRespond agentClaimPaths
    agentFinishRun agentRunLog onAgentRunLogged agentRevertRun onAgentBridgeCancel agentRuntimeStatus`.split(/\s+/),
}

const wanted = new Map()
for (const [cap, names] of Object.entries(groups)) {
  for (const name of names) {
    if (wanted.has(name)) throw new Error(`two groups for ${name}`)
    wanted.set(name, cap)
  }
}
for (const name of coreNames) {
  if (wanted.has(name)) throw new Error(`core and group both name ${name}`)
}

function extractInterface(file, iface) {
  const text = readFileSync(file, 'utf8')
  const token = `interface ${iface} {`
  const at = text.indexOf(token)
  if (at < 0) throw new Error(`no ${iface} in ${file}`)
  const start = at + token.length
  let depth = 1
  let i = start
  while (i < text.length && depth) {
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') depth -= 1
    i += 1
  }
  const body = text.slice(start, i - 1)
  const lines = splitLines(body)
  const members = []
  let pending = []
  let idx = 0
  while (idx < lines.length) {
    const line = lines[idx]
    const decl = /^ {2}([A-Za-z0-9_]+)(\??)\s*[\(:]/.exec(line)
    if (!decl) {
      pending.push(line)
      idx += 1
      continue
    }
    const name = decl[1]
    const block = [...pending, line]
    pending = []
    let nest = line.split('{').length - line.split('}').length
    idx += 1
    while (idx < lines.length && nest > 0) {
      block.push(lines[idx])
      nest += lines[idx].split('{').length - lines[idx].split('}').length
      idx += 1
    }
    if (nest === 0) {
      while (idx < lines.length) {
        const next = lines[idx]
        if (/^ {2}[A-Za-z0-9_]+\??\s*[\(:]/.test(next) || /^\s*\/\*/.test(next) || /^\s*\/\//.test(next)) break
        block.push(next)
        idx += 1
        if (next.trimEnd().endsWith(';')) break
      }
    }
    members.push({ name, block: block.join('\n').replace(/PoutineIpc(Send)?Method/g, 'Ipc$1Method') })
  }
  return { text, at, end: i, members }
}

function methodNames(file, pattern) {
  const names = new Set()
  for (const line of splitLines(readFileSync(file, 'utf8'))) {
    const match = pattern.exec(line)
    if (match) names.add(match[1])
  }
  return names
}

function parseCapabilities(file) {
  const rows = {}
  let host = null
  for (const line of splitLines(readFileSync(file, 'utf8'))) {
    const hostLine = /^ {2}([A-Za-z]+):\s*$/.exec(line)
    if (hostLine) {
      host = hostLine[1]
      rows[host] = {}
      continue
    }
    const kv = /^ {4}([A-Za-z0-9]+):\s*(.+?)\s*$/.exec(line)
    if (!kv || !host) continue
    const raw = kv[2]
    rows[host][kv[1]] = raw === 'true' ? true : raw === 'false' ? false : raw
  }
  return rows
}

function enabledHosts(cap, rows) {
  const hosts = []
  for (const [host, row] of Object.entries(rows)) {
    if (cap === 'codingAgentSandbox') {
      if (row.codingAgentSandbox && row.codingAgentSandbox !== 'none') hosts.push(host)
    } else if (row[cap] === true) hosts.push(host)
  }
  return hosts
}

function requireMember(block, name) {
  return block.replace(new RegExp(`^( {2}${name})\\?`, 'm'), '$1')
}

const platform = extractInterface('src/platform/platformApiTypes.ts', 'PlatformApi')
const poutine = extractInterface('src/vite-env.d.ts', 'PoutineApi')
const byName = new Map(platform.members.map((member) => [member.name, member]))
for (const member of poutine.members) {
  if (!byName.has(member.name)) byName.set(member.name, member)
}

const preload = methodNames('electron/preload.ts', /^ {2}([A-Za-z0-9_]+)\s*[:\(]/)
const capacitor = methodNames('src/platform/capacitorPlatformApi.ts', /^ {2}(?:async |public |override |private |protected )*(?:async )?([A-Za-z0-9_]+)\s*[(<]/)
const rows = parseCapabilities('shared/poutine-rules/rules/platform-capabilities.yaml')
const hostHas = {
  mac: (name) => preload.has(name),
  iphone: (name) => capacitor.has(name),
  ipad: (name) => capacitor.has(name),
  windows: () => false,
}

function safe(cap, name) {
  const hosts = enabledHosts(cap, rows).filter((host) => host !== 'windows' || rows.windows?.[cap] === true)
  if (hosts.length === 0) return false
  return hosts.every((host) => hostHas[host]?.(name))
}

const buckets = { core: [], extras: [] }
const tags = {}
const callStyle = {}
for (const [name, member] of byName) {
  const cap = wanted.get(name)
  if (coreNames.has(name) && preload.has(name) && capacitor.has(name)) {
    buckets.core.push(member)
    callStyle[name] = { style: 'core' }
    continue
  }
  if (cap && safe(cap, name)) {
    if (!buckets[cap]) buckets[cap] = []
    buckets[cap].push(member)
    callStyle[name] = { style: 'capability', cap }
    tags[name] = cap
    continue
  }
  buckets.extras.push(member)
  callStyle[name] = { style: 'method' }
  if (cap) tags[name] = cap
}

const ifaceName = {
  speechCapture: 'SpeechCaptureApi',
  speechEngines: 'SpeechEnginesApi',
  lanSync: 'LanSyncApi',
  localInference: 'LocalInferenceApi',
  mlx: 'MlxApi',
  appleFoundationModels: 'AppleFoundationModelsApi',
  secureKeyStorage: 'SecureKeyStorageApi',
  touchId: 'TouchIdApi',
  shareExtension: 'ShareExtensionApi',
  safariMailClipping: 'SafariMailClippingApi',
  fileVault: 'FileVaultApi',
  sleepProxy: 'SleepProxyApi',
  sync: 'SyncCapabilityApi',
  codingAgentSandbox: 'CodingAgentSandboxApi',
}

function render(name, title, members) {
  if (!members?.length) return ''
  const body = members.map((member) => requireMember(member.block, member.name).trimEnd()).join('\n')
  return `export interface ${title} {\n${body}\n}\n`
}

const capKeys = Object.keys(ifaceName).filter((cap) => buckets[cap]?.length)
let header = platform.text.slice(0, platform.at).replace(
  / \* PlatformApi is a subset of PoutineApi \(global in vite-env\.d\.ts\) — only the\n \* methods that must be platform-agnostic are here\. Electron-only APIs\n \* \(windowing, browser extension, always-on-top, eval dialogs\) stay on\n \* window\.poutine and are only called in Electron-specific code paths\.\n/u,
  ` * One bridge type. CorePlatformApi is what every host implements. Each other\n * group is a platform-capabilities.yaml key: a host whose row has the\n * capability implements that group. Anything a host may omit stays optional\n * on PlatformApi (Partial), including desktop-only methods the table does not name.\n`,
)
if (!header.includes("import type { PoutineAppCommand }")) {
  header = header.replace(
    "import type { PlatformWindowIdentity } from './windowSessionTypes'\n",
    "import type { PlatformWindowIdentity } from './windowSessionTypes'\nimport type { PoutineAppCommand } from './appCommandTypes'\nimport type { InvariantViolation } from './devInvariantTypes'\n",
  )
}
const parts = [header.trimEnd(), '']
parts.push('/** Methods every host implements. Required. */')
parts.push(render('core', 'CorePlatformApi', buckets.core))
for (const cap of capKeys) {
  parts.push(`/** YAML capability \`${cap}\`. Required on a host whose row enables it. */`)
  parts.push(render(cap, ifaceName[cap], buckets[cap]))
}
parts.push('/** Methods a host may omit. Not a YAML capability by themselves. */')
parts.push(render('extras', 'HostBridgeExtras', buckets.extras))
const partial = [...capKeys.map((cap) => ifaceName[cap]), 'HostBridgeExtras'].join(' &\n  ')
parts.push(`export interface PlatformCapabilityApis {
${capKeys.map((cap) => `  ${cap}: ${ifaceName[cap]}`).join('\n')}
}

export type PlatformApiCapability = keyof PlatformCapabilityApis

/** The one bridge. Capability groups are optional because not every host's YAML row enables them. */
export type PlatformApi = CorePlatformApi & Partial<
  ${partial}
>
`)
// invariant monitor shape must not import src/app. The old PoutineApi pointed at invariantProbe.
const nextTypes = parts.join('\n').replace(
  /invariantMonitors\??: import\([^)]*invariantProbe[^)]*\)\.InvariantMonitorBridge/u,
  `invariantMonitors?: {
    enabled: boolean
    settle: () => Promise<InvariantViolation[]>
    onViolation: (callback: (violation: InvariantViolation) => void) => () => void
  }`,
)
if (nextTypes.includes('invariantProbe')) {
  const line = splitLines(nextTypes).find((item) => item.includes('invariantProbe'))
  throw new Error(`platform contract still names invariantProbe: ${line}`)
}

function walk(dir, out) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      if (entry === 'node_modules' || entry === 'public') continue
      walk(full, out)
    } else if (/\.(ts|tsx)$/u.test(entry)) out.push(full)
  }
}

function rewriteCalls(text) {
  // Consume an optional method-level `?.` so `platformApi()?.name?.(` does not leave a stray dot.
  return text.replace(/platformApi\(\)\?\.([A-Za-z0-9_]+)(\?\.)?/gu, (full, name, opt) => {
    const style = callStyle[name]
    if (!style) throw new Error(`unmapped call ${full}`)
    if (style.style === 'core') return `corePlatformApi()?.${name}`
    if (style.style === 'capability') return `platformCapability('${style.cap}')?.${name}`
    return opt ? `platformMethod('${name}')?.` : `platformMethod('${name}')`
  })
}

function updateApiImport(text, file) {
  const used = ['corePlatformApi', 'platformCapability', 'platformMethod'].filter((name) => new RegExp(`\\b${name}\\b`).test(text))
  if (used.length === 0) return text
  const re = /import\s+(type\s+)?\{([^}]*)\}\s+from\s+(['"][^'"]*\/platformApi['"])/gu
  const matches = [...text.matchAll(re)]
  const match = matches.find((item) => !item[1])
  if (!match) throw new Error(`no value platformApi import in ${file}`)
  const specifiers = match[2].split(',').map((part) => part.trim()).filter(Boolean)
  const have = new Set(specifiers)
  const rest = text.slice(0, match.index) + text.slice(match.index + match[0].length)
  if (!rest.includes('platformApi(') && !/\bplatformApi\b/u.test(rest)) {
    const idx = specifiers.indexOf('platformApi')
    if (idx >= 0) specifiers.splice(idx, 1)
  }
  for (const name of used) if (!have.has(name) && !specifiers.includes(name)) specifiers.push(name)
  const multiline = match[2].includes('\n') || specifiers.length > 4
  const body = multiline
    ? `\n${specifiers.map((name) => `  ${name},`).join('\n')}\n`
    : ` ${specifiers.join(', ')} `
  return text.slice(0, match.index) + `import {${body}} from ${match[3]}` + text.slice(match.index + match[0].length)
}

const srcFiles = []
walk('src', srcFiles)
const skipCallRewrite = new Set(['src/tests/concernOwners.test.ts'])
let callFiles = 0
for (const file of srcFiles) {
  if (skipCallRewrite.has(file)) continue
  const before = readFileSync(file, 'utf8')
  if (!before.includes('platformApi()?.')) continue
  let text = rewriteCalls(before)
  text = updateApiImport(text, file)
  if (text === before) continue
  callFiles += 1
  if (apply) writeFileSync(file, text)
  else console.log(`would rewrite calls ${file}`)
}

function relativeImport(fromFile) {
  let rel = path.relative(path.dirname(fromFile), 'src/platform/platformApiTypes.ts')
  if (!rel.startsWith('.')) rel = `./${rel}`
  return rel.replace(/\.ts$/u, '').replaceAll('\\', '/')
}

let renamed = 0
for (const file of srcFiles) {
  if (file === 'src/vite-env.d.ts' || file === 'src/platform/platformApiTypes.ts' || file === 'src/platform/ipcChannels.ts') continue
  const before = readFileSync(file, 'utf8')
  if (!before.includes('PoutineApi')) continue
  let text = before.replaceAll('PoutineApi', 'PlatformApi')
  if (!text.includes("platformApiTypes")) {
    const spec = relativeImport(file)
    const line = `import type { PlatformApi } from '${spec}'\n`
    const firstImport = text.search(/^import /mu)
    text = firstImport < 0 ? line + text : text.slice(0, firstImport) + line + text.slice(firstImport)
  }
  renamed += 1
  if (apply) writeFileSync(file, text)
  else console.log(`would rename PoutineApi ${file}`)
}

let vite = poutine.text.slice(0, poutine.at).replace(/\/\*\* A PoutineApi method[\s\S]*?\*\/\n/u, '').replace(/type PoutineIpc(?:Send)?Method<[\s\S]*?\n/gu, '')
vite = vite.slice(0, vite.indexOf('interface PoutineApi')) + poutine.text.slice(poutine.end)
vite = vite.replace('poutine?: PoutineApi', "poutine?: import('./platform/platformApiTypes').PlatformApi")
// Drop type aliases that nothing left in the file names.
for (let pass = 0; pass < 8; pass += 1) {
  const aliases = [...vite.matchAll(/^type ([A-Za-z0-9_]+) =/gmu)].map((match) => match[1])
  let dropped = false
  for (const name of aliases) {
    const uses = vite.split(name).length - 1
    if (uses === 1) {
      vite = vite.replace(new RegExp(`^type ${name} =[\\s\\S]*?\\n(?=type |interface |declare |\\n\\/\\/\\/|$)`, 'mu'), '')
      dropped = true
    }
  }
  if (!dropped) break
}

const helper = `
let readDeviceClass = () => 'mac'

/** App boot registers getDeviceClass. Until then a desktop host is mac, which matches getDeviceClass off mobile. */
export function setPlatformDeviceClassReader(reader) {
  readDeviceClass = reader
}

function capabilityRow() {
  return generatedPlatformCapabilities(readDeviceClass())
}

const memberCapability = ${JSON.stringify(tags, null, 2)}

function capabilityEnabled(name, row) {
  if (name === 'codingAgentSandbox') return row.codingAgentSandbox !== 'none'
  return row[name] === true
}

/** Core methods, or null before the host bridge exists. */
export function corePlatformApi() {
  return platformApi()
}

/**
 * The capability group when this host's YAML row enables it, otherwise null.
 * A missing capability is null — callers do not optional-call the method.
 */
export function platformCapability(name) {
  if (!capabilityEnabled(name, capabilityRow())) return null
  const api = platformApi()
  if (!api) return null
  return api as Group
}

/**
 * A method the YAML row may turn off, or that this host may omit.
 * Null when the capability is off or the method is absent. Does not call it.
 */
export function platformMethod(name) {
  const cap = memberCapability[name]
  if (cap && !capabilityEnabled(cap, capabilityRow())) return null
  const api = platformApi()
  if (!api) return null
  const value = api[name]
  if (typeof value === 'function') return value.bind(api)
  return value ?? null
}
`

let apiFile = readFileSync('src/platform/platformApi.ts', 'utf8')
if (!apiFile.includes('setPlatformDeviceClassReader')) {
  apiFile = apiFile.replace(
    "import type { PlatformApi } from './platformApiTypes'\n",
    "import type { PlatformApi, PlatformApiCapability } from './platformApiTypes'\nimport { generatedPlatformCapabilities, type PlatformCapabilityRow } from '../domain/poutineRules'\n",
  )
  apiFile = `${apiFile.trimEnd()}\n${helper}`
  // The helper is JS in the codemod; the written file is TypeScript. Retype it below.
  apiFile = apiFile.replace(
    'let readDeviceClass = () => \'mac\'',
    "let readDeviceClass: () => 'mac' | 'windows' | 'ipad' | 'iphone' = () => 'mac'",
  ).replace(
    'export function setPlatformDeviceClassReader(reader) {',
    "export function setPlatformDeviceClassReader(reader: () => 'mac' | 'windows' | 'ipad' | 'iphone') {",
  ).replace(
    'function capabilityEnabled(name, row) {',
    'function capabilityEnabled(name: keyof PlatformCapabilityRow, row: PlatformCapabilityRow) {',
  ).replace(
    'const memberCapability = ',
    'const memberCapability: Partial<Record<keyof PlatformApi, keyof PlatformCapabilityRow>> = ',
  ).replace(
    'export function corePlatformApi() {',
    'export function corePlatformApi(): import(\'./platformApiTypes\').CorePlatformApi | null {',
  ).replace(
    'export function platformCapability(name) {',
    'export function platformCapability<K extends PlatformApiCapability>(name: K): import(\'./platformApiTypes\').PlatformCapabilityApis[K] | null {',
  ).replace(
    'return api as Group',
    'return api as import(\'./platformApiTypes\').PlatformCapabilityApis[K]',
  ).replace(
    'export function platformMethod(name) {',
    'export function platformMethod<K extends keyof PlatformApi>(name: K): BoundMethod<PlatformApi[K]> {',
  ).replace(
    'const memberCapability: Partial<Record<keyof PlatformApi, keyof PlatformCapabilityRow>> = ',
    `type BoundMethod<T> = [T] extends [(...args: infer A) => infer R] ? ((...args: A) => R) | null : NonNullable<T> | null\n\nconst memberCapability: Partial<Record<keyof PlatformApi, keyof PlatformCapabilityRow>> = `,
  )
}

let policy = readFileSync('src/app/platformPolicy.ts', 'utf8')
policy = policy.replaceAll('PoutineApi', 'PlatformApi')
if (!policy.includes('setPlatformDeviceClassReader')) {
  policy = policy.replace(
    "import { platformApi } from '../platform/platformApi'\n",
    "import { platformApi, setPlatformDeviceClassReader } from '../platform/platformApi'\n",
  )
  policy = `${policy.trimEnd()}\n\nsetPlatformDeviceClassReader(getDeviceClass)\n`
}

let helperTest = readFileSync('src/test/testPlatformApi.ts', 'utf8')
if (!helperTest.includes('as PlatformApi')) {
  helperTest = helperTest.replace(
    'return { confirmDestructive: async () => ({ confirmed: false }), ...overrides }\n',
    'return { confirmDestructive: async () => ({ confirmed: false }), ...overrides } as PlatformApi\n',
  )
}

let probe = readFileSync('src/app/invariantProbe.ts', 'utf8')
if (!probe.includes("platformApiTypes")) {
  probe = probe.replace(
    "import type { InvariantViolation } from '../platform/devInvariantTypes'\n",
    "import type { InvariantViolation } from '../platform/devInvariantTypes'\nimport type { PlatformApi } from '../platform/platformApiTypes'\n",
  )
  probe = probe.replace(
    /export type InvariantMonitorBridge = \{[\s\S]*?\}\n/u,
    "export type InvariantMonitorBridge = NonNullable<PlatformApi['invariantMonitors']>\n",
  )
}

const summary = {
  core: buckets.core.length,
  extras: buckets.extras.length,
  groups: Object.fromEntries(capKeys.map((cap) => [cap, buckets[cap].length])),
  taggedExtras: Object.keys(tags).length,
  callFiles,
  renamed,
  members: byName.size,
}
console.log(JSON.stringify(summary))
if (!apply) {
  console.log('dry run')
} else {
  writeFileSync('src/platform/platformApiTypes.ts', `${nextTypes.trimEnd()}\n`)
  writeFileSync('src/vite-env.d.ts', vite)
  writeFileSync('src/platform/platformApi.ts', apiFile)
  writeFileSync('src/app/platformPolicy.ts', policy)
  writeFileSync('src/test/testPlatformApi.ts', helperTest)
  writeFileSync('src/app/invariantProbe.ts', probe)
  console.log('applied')
}
