// The one owner of how the packaged Mac app is signed (RL2/RL3, `build.mac.sign` in
// package.json). electron-builder's own entitlements map gives every path but the .app
// the inherit plist, so the Swift helpers, the coding-agent CLIs and the Share appex all
// got Electron's JIT/library-validation keys, and the Sandbox helper (no embedded
// Info.plist) lost its fixed identifier. This custom sign replaces that map with
// `entitlementsForSignedPath`:
// 1. the Share appex is signed first with its sandbox plist (electron-builder skips
//    Contents/PlugIns, and @electron/osx-sign never signs an .appex as a bundle);
// 2. @electron/osx-sign signs every other nested Mach-O individually, deepest first,
//    each with hardened runtime, a secure timestamp and the plist (and identifier) from
//    the map, and seals the .app last, without --deep, so the nested signatures stay.
// electron-builder would notarize after this function returns. package.json sets
// mac.notarize false so it cannot. scripts/mac-after-sign.mjs verifies the seal and
// notarizes only when POUTINE_NOTARIZE=1. A build with no signing identity never calls this.
import { execFileSync } from 'node:child_process'
import { codesignBin } from './lib/systemBins.mjs'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripTrailing } from './lib/textTails.mjs'
import { expandTeamPrefix, readAppleTeam, signingLocalXcconfigRel, teamPrefixVariable } from './lib/signingTeam.mjs'

export const HOST_ENTITLEMENTS = 'mac/Host/Poutine.entitlements'
export const INHERIT_ENTITLEMENTS = 'mac/Host/PoutineInherit.entitlements'
/** An empty plist: no entitlements (the Swift helpers, the Codex CLI, the CLIs' libraries). */
export const HELPER_ENTITLEMENTS = 'mac/Host/PoutineHelper.entitlements'
/** allow-jit + allow-unsigned-executable-memory: the Claude (Bun) and Copilot (Node) CLIs. */
export const CLI_ENTITLEMENTS = 'mac/Host/PoutineCli.entitlements'
export const SHARE_ENTITLEMENTS = 'mac/ShareExtension/PoutineShareExtension.entitlements'

/**
 * The Swift helpers in Contents/Resources (`build.extraResources`) and the fixed code
 * identifier each keeps: its designated requirement, and so its keychain and Local
 * Network grants, depends on it. The helper build scripts sign with the same ids.
 */
export const SWIFT_HELPER_IDENTIFIERS = {
  PoutineLanSyncHelper: 'app.poutine.lan-sync-helper',
  PoutineSpeechHelper: 'app.poutine.speech-helper',
  PoutineSandboxHelper: 'app.poutine.sandbox-helper',
}

function normalizePath(filePath) {
  const slashes = String(filePath).replaceAll('\\', '/')
  return slashes.length > 1 ? stripTrailing(slashes, '/') : slashes
}

/** A packaged PlugIns/*.appex bundle, including paths nested inside it. */
export function isPluginAppexPath(filePath) {
  return /(?:^|\/)PlugIns\/[^/]+\.appex(?:\/|$)/u.test(normalizePath(filePath))
}

// The bundled coding-agent CLIs (electron/codingAgentBinaries.ts, `build.asarUnpack`).
const unpackedPackage = (scopeAndPrefix) => new RegExp(`^/Contents/Resources/app\\.asar\\.unpacked/(?:.*/)?node_modules/${scopeAndPrefix}[^/]*/`, 'u')
const codexPackage = unpackedPackage('@openai/codex-')
const claudePackage = unpackedPackage('@anthropic-ai/claude-agent-sdk-')
const copilotPackage = unpackedPackage('@github/copilot-sdk-')

/**
 * Per-binary signing rules (D3), first match wins. `match` gets the normalized path
 * relative to the .app: '' for the .app itself, `/Contents/...` for a nested path.
 */
const signedPathRules = [
  { match: (rel) => rel === '', entitlements: HOST_ENTITLEMENTS },
  { match: (rel) => isPluginAppexPath(rel), entitlements: SHARE_ENTITLEMENTS },
  ...Object.entries(SWIFT_HELPER_IDENTIFIERS).map(([name, identifier]) => ({
    match: (rel) => rel === `/Contents/Resources/${name}`,
    entitlements: HELPER_ENTITLEMENTS,
    identifier,
  })),
  { match: (rel) => codexPackage.test(rel), entitlements: HELPER_ENTITLEMENTS },
  { match: (rel) => claudePackage.test(rel) && rel.endsWith('/claude'), entitlements: CLI_ENTITLEMENTS },
  { match: (rel) => copilotPackage.test(rel) && rel.endsWith('/copilot-runtime'), entitlements: CLI_ENTITLEMENTS },
  // The CLIs' native modules and dylibs: entitlements never apply to a library.
  { match: (rel) => claudePackage.test(rel) || copilotPackage.test(rel), entitlements: HELPER_ENTITLEMENTS },
  // Electron's helpers, frameworks and main executable; SG6 narrows this plist.
  { match: () => true, entitlements: INHERIT_ENTITLEMENTS },
]

function signedPathRule(filePath, appPath) {
  const path = normalizePath(filePath)
  const app = normalizePath(appPath)
  const inApp = app && (path === app || path.startsWith(`${app}/`))
  const rel = inApp ? path.slice(app.length) : `/${path.replace(/^\/+/u, '')}`
  return signedPathRules.find((rule) => rule.match(rel))
}

/**
 * Entitlements plist (repo-relative) for one path inside a signed Mac app: the host
 * plist for the .app, the Share plist for anything in PlugIns/*.appex, the empty helper
 * plist for the Swift helpers, Codex and the CLIs' libraries, the CLI plist for the
 * Claude and Copilot executables, and the inherit plist for everything else.
 */
export function entitlementsForSignedPath(filePath, appPath = '') {
  return signedPathRule(filePath, appPath).entitlements
}

/** The fixed `--identifier` a path is signed with, or null to keep codesign's default. */
export function identifierForSignedPath(filePath, appPath = '') {
  return signedPathRule(filePath, appPath).identifier ?? null
}

export function codesignArgs({ identity, entitlementsPath, targetPath, secureTimestamp, keychain = null }) {
  const args = ['--force', '--sign', identity]
  if (keychain) args.push('--keychain', keychain)
  args.push('--entitlements', entitlementsPath, '--options', 'runtime')
  args.push(secureTimestamp ? '--timestamp' : '--timestamp=none')
  args.push(targetPath)
  return args
}

/**
 * Where codesign reads each entitlements plist (repo-relative `rel`) from. A plist naming `$(TeamIdentifierPrefix)`
 * (the host's and the appex's share app group) is written once into `outDir` with the builder's team filled in, as
 * Xcode would: codesign expands no variable. The others are read from the repo. A plist that needs the team and no
 * team set fails: the app group would be wrong. `team` comes from `readAppleTeam` (scripts/lib/signingTeam.mjs).
 * @param {{ repoRoot: string, team: string | null, outDir?: string | null }} options
 * @returns {(rel: string) => string}
 */
export function teamEntitlementsFiles({ repoRoot, team, outDir = null }) {
  const paths = new Map()
  let dir = outDir
  const resolve = (rel) => {
    const source = join(repoRoot, rel)
    const text = readFileSync(source, 'utf8')
    if (!text.includes(teamPrefixVariable)) return source
    if (!team) throw new Error(`mac sign: ${rel} names the team's app group and no Apple team is set: put DEVELOPMENT_TEAM in ${signingLocalXcconfigRel} (copy its .example) or set POUTINE_APPLE_TEAM_ID`)
    dir ??= mkdtempSync(join(tmpdir(), 'poutine-entitlements-'))
    const path = join(dir, basename(rel))
    writeFileSync(path, expandTeamPrefix(text, team))
    return path
  }
  return (rel) => {
    if (!paths.has(rel)) paths.set(rel, resolve(rel))
    return paths.get(rel)
  }
}

const repoEntitlementsFile = (repoRoot) => (rel) => join(repoRoot, rel)

/**
 * @electron/osx-sign per-file options for `filePath`: the map's plist and identifier, always hardened.
 * @param {string} filePath
 * @param {{ appPath: string, repoRoot: string, base?: { requirements?: string, additionalArguments?: string[] } | null, entitlementsFile?: (rel: string) => string }} options
 */
export function perFileSignOptions(filePath, { appPath, repoRoot, base = null, entitlementsFile = repoEntitlementsFile(repoRoot) }) {
  const identifier = identifierForSignedPath(filePath, appPath)
  return {
    entitlements: entitlementsFile(entitlementsForSignedPath(filePath, appPath)),
    hardenedRuntime: true,
    // Left unset, osx-sign passes a plain `--timestamp` (Apple's secure timestamp).
    timestamp: undefined,
    requirements: base?.requirements,
    additionalArguments: [...(base?.additionalArguments ?? []), ...(identifier ? ['--identifier', identifier] : [])],
  }
}

export function shareAppexPath(appPath) {
  return join(appPath, 'Contents', 'PlugIns', 'PoutineShareExtension.appex')
}

/** The Info.plist key the appex names its team-prefixed share app group under (filled by the build). */
export const SHARE_APP_GROUP_INFO_KEY = 'PoutineAppGroupIdentifier'

const machOFileTypes = { 1: 'object', 2: 'executable', 6: 'dylib', 8: 'bundle' }

/** What a Mach-O file is ('executable', 'dylib', 'bundle', 'object', 'other'), the first slice of a universal one; null if not Mach-O. */
export function machOKind(bytes) {
  if (!bytes || bytes.length < 16) return null
  if (bytes.readUInt32BE(0) === 0xcafebabe) {
    const offset = bytes.length >= 20 ? bytes.readUInt32BE(16) : 0
    return offset > 0 && offset < bytes.length ? machOKind(bytes.subarray(offset)) : null
  }
  const magic = bytes.readUInt32LE(0)
  if (magic !== 0xfeedfacf && magic !== 0xfeedface) return null
  return machOFileTypes[bytes.readUInt32LE(12)] ?? 'other'
}

/** codesign arguments that print the entitlements embedded in `targetPath` as an XML plist. */
export function embeddedEntitlementsArgs(targetPath) {
  return ['-d', '--entitlements', '-', '--xml', targetPath]
}

/**
 * What is wrong with a built Share appex: its executable must be a Mach-O executable (codesign embeds
 * entitlements only in one; a library carries none, so the extension would run unsandboxed and outside its app
 * group), and when it was signed (`entitlementsXml`, from `embeddedEntitlementsArgs`) the embedded entitlements
 * must turn on the sandbox and list the app group its Info.plist names.
 * @param {{ executable: Buffer | null, entitlementsXml?: string | null, infoPlist?: string | null }} built
 */
export function shareAppexProblems({ executable, entitlementsXml = null, infoPlist = null }) {
  const problems = []
  const kind = machOKind(executable)
  if (kind !== 'executable') problems.push(`the appex binary is ${kind ? `a Mach-O ${kind}` : 'not a Mach-O file'}, not an executable: build mac/ShareExtension as an executable product linked with -e _NSExtensionMain`)
  if (entitlementsXml === null) return problems
  if (!/<key>com\.apple\.security\.app-sandbox<\/key>\s*<true\s*\/>/u.test(entitlementsXml)) problems.push('the signed appex lacks the com.apple.security.app-sandbox entitlement')
  const groupsBlock = /<key>com\.apple\.security\.application-groups<\/key>\s*<array>([\s\S]*?)<\/array>/u.exec(entitlementsXml)?.[1] ?? ''
  const groups = [...groupsBlock.matchAll(/<string>([^<]+)<\/string>/gu)].map((m) => m[1])
  const group = new RegExp(`<key>${SHARE_APP_GROUP_INFO_KEY}</key>\\s*<string>([^<]*)</string>`, 'u').exec(infoPlist ?? '')?.[1] ?? ''
  if (!group || group.includes('$(')) problems.push(`the appex Info.plist names no filled ${SHARE_APP_GROUP_INFO_KEY}`)
  else if (!groups.includes(group)) problems.push(`the signed appex lacks the app-group entitlement ${group}`)
  return problems
}

/** codesign arguments for the Share appex bundle, signed before the app's walk and seal. */
export function shareAppexSignArgs({ appPath, repoRoot, identity, keychain = null, entitlementsFile = repoEntitlementsFile(repoRoot) }) {
  const appexPath = shareAppexPath(appPath)
  const entitlements = entitlementsForSignedPath(appexPath, appPath)
  if (entitlements !== SHARE_ENTITLEMENTS) throw new Error(`refusing to sign ${appexPath} with ${entitlements}`)
  return codesignArgs({ identity, keychain, entitlementsPath: entitlementsFile(entitlements), targetPath: appexPath, secureTimestamp: true })
}

function repoRootDir() {
  return join(dirname(fileURLToPath(import.meta.url)), '..')
}

// electron-builder's own sign (`@electron/osx-sign` with its retry), resolved from the
// electron-builder install, so it is the app-builder-lib (and osx-sign) that runs this hook.
function electronBuilderSign() {
  const fromElectronBuilder = createRequire(createRequire(import.meta.url).resolve('electron-builder'))
  return fromElectronBuilder('app-builder-lib/out/codeSign/macCodeSign.js').sign
}

/**
 * Signs the packaged app. `opts` are the @electron/osx-sign options electron-builder
 * built (`app`, `identity`, `keychain`, its own `optionsForFile`, its ignore list).
 */
export async function signMacApp(opts, deps = {}) {
  if (!opts?.app || !opts.identity) throw new Error('mac sign: missing app or identity')
  const repoRoot = deps.repoRoot ?? repoRootDir()
  const exists = deps.appexExists ?? existsSync
  const appexPath = shareAppexPath(opts.app)
  if (!exists(appexPath)) throw new Error(`mac sign: share extension is missing at ${appexPath}`)
  const entitlementsFile = deps.entitlementsFile ?? teamEntitlementsFiles({ repoRoot, team: readAppleTeam(repoRoot) })
  const run = deps.runCodesign ?? ((args) => execFileSync(codesignBin, args, { stdio: 'inherit' }))
  run(shareAppexSignArgs({ appPath: opts.app, repoRoot, identity: opts.identity, keychain: opts.keychain ?? null, entitlementsFile }))
  const sign = deps.sign ?? electronBuilderSign()
  const base = opts.optionsForFile
  await sign({
    ...opts,
    optionsForFile: (filePath) => perFileSignOptions(filePath, { appPath: opts.app, repoRoot, base: base ? base(filePath) : null, entitlementsFile }),
  })
}

// electron-builder calls `sign(opts, packager)`; the packager is not needed.
export default function sign(opts) {
  return signMacApp(opts)
}

export const notarizeProfileMessage = 'Run xcrun notarytool store-credentials <name> yourself (S25)'

export function packagedMacAppPath(context) {
  const filename = context?.packager?.appInfo?.productFilename
  if (!context?.appOutDir || !filename) throw new Error('mac afterSign: missing app output')
  return join(context.appOutDir, `${filename}.app`)
}

/** `build.mac` must keep notarization off in electron-builder and name the afterSign finisher. */
export function macNotarizeConfigProblems(mac = {}, afterSign) {
  const problems = []
  if (mac.notarize !== false) problems.push('mac.notarize must be false')
  if (mac.hardenedRuntime !== true) problems.push('mac.hardenedRuntime must be true')
  if (afterSign !== 'scripts/mac-after-sign.mjs') problems.push('afterSign must be scripts/mac-after-sign.mjs')
  return problems
}

async function notarizeWithNotarytool({ appPath, keychainProfile }) {
  const { notarize } = await import('@electron/notarize')
  await notarize({ appPath, keychainProfile })
}

/**
 * After the nested binaries, the appex and the app seal: verify, then notarize only
 * when POUTINE_NOTARIZE=1 and POUTINE_NOTARY_PROFILE is set. A missing profile fails
 * closed. Plan runs do not set POUTINE_NOTARIZE, so this never calls Apple.
 */
export async function finishSignedMacApp(context, deps = {}) {
  if (context?.electronPlatformName && context.electronPlatformName !== 'darwin') return { notarized: false }
  const appPath = deps.appPath ?? packagedMacAppPath(context)
  const env = deps.env ?? process.env
  const run = deps.run ?? ((command, args) => execFileSync(command, args, { stdio: 'inherit' }))
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath])
  if (env.POUTINE_NOTARIZE !== '1') return { notarized: false }
  const profile = String(env.POUTINE_NOTARY_PROFILE ?? '').trim()
  if (!profile) throw new Error(notarizeProfileMessage)
  await (deps.notarize ?? notarizeWithNotarytool)({ appPath, keychainProfile: profile })
  run('/usr/bin/xcrun', ['stapler', 'validate', appPath])
  run('/usr/sbin/spctl', ['-a', '-vv', '-t', 'exec', appPath])
  return { notarized: true }
}
