import { splitLines } from './lib/splitLines.mjs'
import { stopProcess } from './lib/runWithTimeout.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listDirectChildCommands } from './lib/processListing.mjs'
import { hostPlatform } from '../electron/platform/host.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Resolves a path inside an installed package the way Node does: walk up from the repo root
 * until a `node_modules` containing it is found. A git worktree (`.claude/worktrees/<name>`)
 * has no `node_modules` of its own — its dependencies live in the primary checkout above it —
 * so joining `root/node_modules/...` unconditionally would break `npm run dev` there.
 */
function resolveFromNodeModules(...segments) {
  for (let dir = root; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', ...segments)
    if (existsSync(candidate)) return candidate
    if (dirname(dir) === dir) return join(root, 'node_modules', ...segments)
  }
}
const runDir = join(root, '.codex', 'run')
const registryPath = join(runDir, 'app.json')
const portPath = join(runDir, 'port.json')
const logPath = join(runDir, 'app.log')
const prunerPath = join(root, 'scripts', 'dev-electron-pruner.mjs')
const electronAppPath = resolveFromNodeModules('electron', 'dist', 'Electron.app')
const brandedElectronDistPath = join(runDir, 'electron-dist')
const brandedElectronAppPath = join(brandedElectronDistPath, 'Electron.app')
const brandedElectronInfoPlistPath = join(brandedElectronAppPath, 'Contents', 'Info.plist')
const brandedElectronResourcesPath = join(brandedElectronAppPath, 'Contents', 'Resources')
const poutineDevIconFile = 'poutine-fry-icon.icns'
const poutineSourceIconPath = join(root, 'assets', poutineDevIconFile)
const poutineDevBundleIdentifier = 'com.poutine.desktop.dev'
const basePort = Number(process.env.POUTINE_DEV_PORT ?? 5173)
const host = process.env.POUTINE_DEV_HOST ?? '127.0.0.1'
const command = process.execPath
const args = [resolveFromNodeModules('electron-vite', 'bin', 'electron-vite.js'), 'dev', '--watch']

function urlFor(port) {
  return `http://${host}:${port}`
}

export function devServerUrlFor(hostname, port) {
  return `http://${hostname}:${port}`
}

export function parseAssignedPortRecord(content) {
  try {
    const record = typeof content === 'string' ? JSON.parse(content) : content
    const assignedPort = Number(record?.port)
    return Number.isInteger(assignedPort) ? assignedPort : null
  } catch {
    // best-effort: malformed port text is not a port
    return null
  }
}

function ensureRunDir() {
  mkdirSync(runDir, { recursive: true })
}

function readRegistry() {
  if (!existsSync(registryPath)) return null
  try {
    return JSON.parse(readFileSync(registryPath, 'utf8'))
  } catch {
    // best-effort: a registry that cannot be read is absent
    return null
  }
}

function writeRegistry(record) {
  ensureRunDir()
  writeFileSync(registryPath, `${JSON.stringify(record, null, 2)}\n`)
}

function clearRegistry() {
  try {
    rmSync(registryPath, { force: true })
  } catch (error) {
    if (error?.code !== 'EPERM' && error?.code !== 'EACCES') throw error
  }
}

function readAssignedPort() {
  if (!existsSync(portPath)) return null
  return parseAssignedPortRecord(readFileSync(portPath, 'utf8'))
}

function writeAssignedPort(port) {
  ensureRunDir()
  writeFileSync(portPath, `${JSON.stringify({ host, port, url: urlFor(port), updatedAt: new Date().toISOString() }, null, 2)}\n`)
}

/** The same Apple Events prompt as the packaged app (package.json extendInfo). Dev launches otherwise inherit the terminal's TCC grants. */
export function devAppleEventsUsageDescription() {
  const extendInfo = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).build?.mac?.extendInfo
  const text = extendInfo?.NSAppleEventsUsageDescription
  if (typeof text !== 'string' || !text) throw new Error('package.json build.mac.extendInfo.NSAppleEventsUsageDescription is missing')
  return text
}

/** `plist` with its closing `</dict></plist>` (and the blanks around them) replaced; unchanged when it does not end that way. */
function replacePlistTail(plist, replacement) {
  const body = plist.trimEnd()
  if (!body.endsWith('</plist>')) return plist
  const inner = body.slice(0, -'</plist>'.length).trimEnd()
  if (!inner.endsWith('</dict>')) return plist
  return inner.slice(0, -'</dict>'.length) + replacement
}

export function updateDevElectronInfoPlist(source, { displayName = 'Poutine', iconFile = poutineDevIconFile, bundleIdentifier = poutineDevBundleIdentifier } = {}) {
  const replaceStringValue = (plist, key, value) => {
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- key is one of the fixed Info.plist keys listed below.
    const pattern = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`)
    if (pattern.test(plist)) return plist.replace(pattern, `$1${value}$2`)
    return replacePlistTail(plist, `\t<key>${key}</key>\n\t<string>${value}</string>\n</dict>\n</plist>\n`)
  }
  // Inject an <array> of <string>s for `key` if it's not already present.
  const ensureStringArray = (plist, key, items) => {
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- key is an internal Info.plist key, not user input.
    if (new RegExp(`<key>${key}</key>`).test(plist)) return plist
    const array = `\t<array>\n${items.map((item) => `\t\t<string>${item}</string>`).join('\n')}\n\t</array>`
    return replacePlistTail(plist, `\t<key>${key}</key>\n${array}\n</dict>\n</plist>\n`)
  }
  const withStrings = [
    ['CFBundleDisplayName', displayName],
    ['CFBundleName', displayName],
    ['CFBundleIdentifier', bundleIdentifier],
    ['CFBundleIconFile', iconFile],
    // macOS Local Network privacy: the LAN-sync helper Poutine spawns makes its outbound
    // connections under THIS app (the TCC-responsible process), so the usage string +
    // declared Bonjour services must live here for the OS to prompt and then allow them.
    // Without this the helper's connections are silently denied ("Timed out reaching the
    // sync peer") and the app never appears under Privacy ▸ Local Network.
    ['NSLocalNetworkUsageDescription', 'Poutine syncs your vault with your other devices on the local network.'],
    ['NSAppleEventsUsageDescription', devAppleEventsUsageDescription()],
  ].reduce((plist, [key, value]) => replaceStringValue(plist, key, value), source)
  return ensureStringArray(withStrings, 'NSBonjourServices', ['_poutine-sync._tcp'])
}

function plistStringValue(source, key) {
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- key is a fixed Info.plist field chosen by the caller.
  return new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(source)?.[1] ?? ''
}

export function devElectronDistNeedsRefresh(sourceInfoPlist, targetInfoPlist) {
  if (!targetInfoPlist) return true
  return plistStringValue(sourceInfoPlist, 'CFBundleShortVersionString') !== plistStringValue(targetInfoPlist, 'CFBundleShortVersionString')
    || plistStringValue(sourceInfoPlist, 'CFBundleVersion') !== plistStringValue(targetInfoPlist, 'CFBundleVersion')
}

function ensureBrandedDevElectronDist() {
  if (hostPlatform() !== 'darwin' || !existsSync(electronAppPath)) return null
  const sourceInfoPlistPath = join(electronAppPath, 'Contents', 'Info.plist')
  if (!existsSync(sourceInfoPlistPath)) return null
  const sourceInfoPlist = readFileSync(sourceInfoPlistPath, 'utf8')
  const targetInfoPlist = existsSync(brandedElectronInfoPlistPath) ? readFileSync(brandedElectronInfoPlistPath, 'utf8') : ''
  if (devElectronDistNeedsRefresh(sourceInfoPlist, targetInfoPlist)) {
    rmSync(brandedElectronDistPath, { recursive: true, force: true })
    mkdirSync(brandedElectronDistPath, { recursive: true })
    cpSync(electronAppPath, brandedElectronAppPath, { recursive: true })
  }
  const source = readFileSync(brandedElectronInfoPlistPath, 'utf8')
  const next = updateDevElectronInfoPlist(source)
  if (existsSync(poutineSourceIconPath)) {
    mkdirSync(brandedElectronResourcesPath, { recursive: true })
    copyFileSync(poutineSourceIconPath, join(brandedElectronResourcesPath, poutineDevIconFile))
    // Some macOS Dock states can still consult Electron's default icon file
    // while the dev bundle metadata cache catches up. Replace that file too so
    // launch/quit animations never flash the Electron logo.
    copyFileSync(poutineSourceIconPath, join(brandedElectronResourcesPath, 'electron.icns'))
  }
  if (next !== source) writeFileSync(brandedElectronInfoPlistPath, next)
  const now = new Date()
  utimesSync(brandedElectronInfoPlistPath, now, now)
  utimesSync(brandedElectronAppPath, now, now)
  try {
    execFileSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', ['-f', brandedElectronAppPath], { stdio: 'ignore' })
  } catch {
    // best-effort: launchServices registration is best-effort; the plist still gets fixed.
  }
  return brandedElectronDistPath
}

function isPidAlive(pid) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error?.code === 'EPERM') return true
    return false
  }
}

export function parseManagedElectronChildren(output, parentPid) {
  if (!parentPid) return []
  return splitLines(output
    )
    .map((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\S.*|)$/u.exec(line)
      if (!match) return null
      return { pid: Number(match[1]), ppid: Number(match[2]), command: match[3] }
    })
    .filter((item) => item && item.ppid === parentPid && /(?:node_modules\/electron\/dist|\.codex\/run\/electron-dist)\/Electron\.app\/Contents\/MacOS\/Electron \.$/u.test(item.command))
    .sort((left, right) => left.pid - right.pid)
}

function managedElectronChildren(parentPid) {
  if (hostPlatform() !== 'darwin' && hostPlatform() !== 'linux') return []
  try {
    return parseManagedElectronChildren(listDirectChildCommands(parentPid), parentPid)
  } catch {
    // best-effort: a process list that cannot be read has no children
    return []
  }
}

function pruneStaleElectronChildren(parentPid) {
  const children = managedElectronChildren(parentPid)
  if (children.length <= 1) return []
  const stale = children.slice(0, -1)
  for (const child of stale) {
    void stopProcess(child.pid)
  }
  return stale.map((child) => child.pid)
}

/** The pruner reads a ps listing of Electron.app. That listing is Darwin and Linux. */
export function devElectronPrunerRuns(platform = hostPlatform()) {
  return platform === 'darwin' || platform === 'linux'
}

function spawnElectronPruner(parentPid, out = 'ignore') {
  if (!devElectronPrunerRuns()) return null
  const child = spawn(process.execPath, [prunerPath, String(parentPid)], {
    cwd: root,
    detached: true,
    stdio: ['ignore', out, out],
    env: {
      ...process.env,
      CODEX_MANAGED: '1',
      CODEX_WORKSPACE: root,
    },
  })
  child.unref()
  return child.pid
}

function ensureElectronPruner(registry) {
  if (!devElectronPrunerRuns()) return registry
  if (!registry?.managed || !registry.pid || !isPidAlive(registry.pid)) return registry
  if (registry.prunerPid && isPidAlive(registry.prunerPid)) return registry
  const prunerPid = spawnElectronPruner(registry.pid)
  const next = { ...registry, prunerPid, prunerStartedAt: new Date().toISOString() }
  writeRegistry(next)
  return next
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port })
    const done = (open) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(open)
    }
    socket.setTimeout(500)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', (error) => done(error?.code === 'EPERM' || error?.code === 'EACCES' ? 'blocked' : false))
  })
}

async function waitForPort(port, timeoutMs = 20_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await isPortOpen(port)) return true
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  return false
}

export async function chooseFirstAvailablePort(startPort, isOpen = isPortOpen, maxAttempts = 100) {
  for (let candidate = startPort; candidate < startPort + maxAttempts; candidate += 1) {
    if (!await isOpen(candidate)) return candidate
  }
  throw new Error(`No available dev port found from ${startPort} through ${startPort + maxAttempts - 1}.`)
}

async function firstAvailablePort(startPort) {
  return chooseFirstAvailablePort(startPort)
}

export function resolveRequestedStartPort({ envPort, assignedPort, registryPort, fallbackPort }) {
  return Number(envPort ?? assignedPort ?? registryPort ?? fallbackPort)
}

export function managedStateIsReusable(state) {
  return state.state === 'managed-running' || state.state === 'managed-starting' || state.state === 'managed-orphaned'
}

async function currentState() {
  let registry = readRegistry()
  if (registry?.managed && isPidAlive(registry.pid)) {
    const pruned = pruneStaleElectronChildren(registry.pid)
    if (pruned.length > 0) {
      console.log(`Pruned stale Poutine Electron app pids: ${pruned.join(', ')}`)
    }
    registry = ensureElectronPruner(registry)
  }
  const registryPort = Number(registry?.port ?? basePort)
  const portOpen = registry?.managed ? await isPortOpen(registryPort) : false
  const pidAlive = registry?.managed ? isPidAlive(registry.pid) : false
  const state = classifyDevServerState({ registry, basePort, portOpen, pidAlive })

  if (state.clearRegistry) {
    clearRegistry()
    const { clearRegistry: _clearRegistry, ...publicState } = state
    return publicState
  }

  return state
}

export function classifyDevServerState({ registry, basePort: fallbackPort, portOpen, pidAlive }) {
  const registryPort = Number(registry?.port ?? fallbackPort)
  const registryUrl = registry?.url ?? urlFor(registryPort)
  const portAvailable = portOpen === true || portOpen === 'blocked'

  if (registry?.managed && pidAlive && portAvailable) {
    return { state: 'managed-running', registry: { ...registry, port: registryPort, url: registryUrl }, portOpen, pidAlive }
  }

  if (registry?.managed && !pidAlive && portOpen === true) {
    return { state: 'managed-orphaned', registry: { ...registry, port: registryPort, url: registryUrl }, portOpen, pidAlive }
  }

  if (registry?.managed && !pidAlive) {
    return { state: 'stopped', registry: null, portOpen: false, pidAlive: false, clearRegistry: true }
  }

  if (registry?.managed && pidAlive && !portOpen) {
    return { state: 'managed-starting', registry: { ...registry, port: registryPort, url: registryUrl }, portOpen, pidAlive }
  }

  return { state: 'stopped', registry: null, portOpen, pidAlive: false }
}

export function stateMessageLines(state) {
  if (state.state === 'managed-running') {
    return [
      `Poutine dev app is running at ${state.registry.url}`,
      `Managed pid: ${state.registry.pid}`,
      ...(state.portOpen === 'blocked' ? ['Port probe was blocked by the sandbox; trusting the live managed pid.'] : []),
    ]
  }
  if (state.state === 'managed-starting') {
    return [
      `Poutine dev app process is alive but ${state.registry.url} is not responding yet.`,
      `Managed pid: ${state.registry.pid}`,
    ]
  }
  if (state.state === 'managed-orphaned') {
    return [
      `Poutine dev app is responding at ${state.registry.url}, but its launcher pid ${state.registry.pid} exited.`,
      'Run npm run dev:restart to replace the orphaned instance with a freshly managed one.',
    ]
  }
  return ['Poutine dev app is not running.']
}

function printState(state) {
  for (const line of stateMessageLines(state)) console.log(line)
}

async function start() {
  const electronOverrideDistPath = ensureBrandedDevElectronDist()
  const state = await currentState()
  if (managedStateIsReusable(state)) {
    printState(state)
    return
  }
  ensureRunDir()
  const port = await firstAvailablePort(resolveRequestedStartPort({
    envPort: process.env.POUTINE_DEV_PORT,
    assignedPort: readAssignedPort(),
    registryPort: state.registry?.port,
    fallbackPort: basePort,
  }))
  const url = urlFor(port)
  writeAssignedPort(port)
  const out = await import('node:fs').then(({ openSync }) => openSync(logPath, 'a'))
  const child = spawn(command, args, {
    cwd: root,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', out, out],
    env: {
      ...process.env,
      CODEX_MANAGED: '1',
      CODEX_WORKSPACE: root,
      CODEX_RUN_ID: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      POUTINE_DEV_HOST: host,
      POUTINE_DEV_PORT: String(port),
      ...(electronOverrideDistPath ? { ELECTRON_OVERRIDE_DIST_PATH: electronOverrideDistPath } : {}),
    },
  })
  child.unref()
  const prunerPid = spawnElectronPruner(child.pid, out)

  const record = {
    managed: true,
    pid: child.pid,
    prunerPid,
    command: `${command} ${args.join(' ')}`,
    cwd: root,
    startedAt: new Date().toISOString(),
    host,
    port,
    url,
    logPath,
  }
  writeRegistry(record)

  const ready = await waitForPort(port)
  console.log(ready ? `Started Poutine dev app at ${url}` : `Started Poutine dev app process; ${url} is not responding yet.`)
  console.log(`Managed pid: ${child.pid}`)
  console.log(`Log: ${logPath}`)
}

async function stop() {
  const registry = readRegistry()
  if (!registry?.managed || !registry.pid) {
    console.log('No managed Poutine dev app is registered.')
    return
  }
  if (registry.pid) {
    if (registry.prunerPid) await stopProcess(registry.prunerPid)
    if (!(await stopProcess(registry.pid, { group: true }))) {
      clearRegistry()
      console.log(`Cleared managed Poutine dev app registry for exited pid ${registry.pid}.`)
      return
    }
  }
  clearRegistry()
  console.log(`Stopped managed Poutine dev app pid ${registry.pid}.`)
}

async function main() {
  const action = process.argv[2] ?? 'start'
  if (action === 'start') return start()
  if (action === 'status') {
    ensureBrandedDevElectronDist()
    return printState(await currentState())
  }
  if (action === 'url') {
    ensureBrandedDevElectronDist()
    const state = await currentState()
    const assignedPort = readAssignedPort()
    return console.log(state.registry?.url ?? urlFor(assignedPort ?? basePort))
  }
  if (action === 'stop') return stop()
  if (action === 'restart') {
    await stop()
    return start()
  }
  console.error(`Unknown action: ${action}`)
  console.error('Usage: node scripts/dev-server-manager.mjs [start|status|url|stop|restart]')
  process.exitCode = 1
}

if (import.meta.main) {
  await main()
}
