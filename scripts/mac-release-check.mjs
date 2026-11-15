// Post-build checks for a Mac release (RL10, X12). Notarization stays off unless
// POUTINE_NOTARIZE=1. Plan runs do not set it, and this script never submits to Apple.
import { existsSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { embeddedEntitlementsArgs, macNotarizeConfigProblems, notarizeProfileMessage, shareAppexPath, shareAppexProblems } from './mac-sign.mjs'
import { walkRepoFiles } from './lib/scanExcludes.mjs'

const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const nonAppleCrypto = /\bimport\s+(?:OpenSSL|Sodium|CryptoSwift|BoringSSL|CNIOBoringSSL)\b/gu
const gitPushArgv = /(?:execFileSync|execSync|spawnSync|execFile|spawn)\(\s*(?:['"]git['"]|gitBin)\s*,\s*\[[^\]]*['"]push['"]/gu

export function countPattern(text, pattern) {
  pattern.lastIndex = 0
  return [...String(text).matchAll(pattern)].length
}

export function nonAppleCryptoHits(files) {
  return files.reduce((sum, file) => sum + countPattern(file.text, nonAppleCrypto), 0)
}

export function gitPushArgvHits(files) {
  return files.reduce((sum, file) => sum + countPattern(file.text, gitPushArgv), 0)
}

export function releaseConfigProblems(pkg, env = process.env) {
  const problems = macNotarizeConfigProblems(pkg?.build?.mac, pkg?.build?.afterSign)
  if (env.POUTINE_NOTARIZE === '1' && !String(env.POUTINE_NOTARY_PROFILE ?? '').trim()) problems.push(notarizeProfileMessage)
  if (env.POUTINE_RELEASE_BUILD === '1' && !String(env.POUTINE_HELPER_SIGN_IDENTITY ?? '').trim()) {
    problems.push('POUTINE_RELEASE_BUILD requires POUTINE_HELPER_SIGN_IDENTITY')
  }
  return problems
}

function plistValue(xml, key) {
  const match = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`, 'u').exec(xml)
  return match?.[1] ?? ''
}

/**
 * Host and appex short versions match, codesign --verify --deep --strict accepts the app, and the appex binary is
 * an executable signed with the sandbox and its app group (`shareAppexProblems`).
 */
export function builtAppProblems(appPath, deps = {}) {
  const exists = deps.exists ?? existsSync
  const run = deps.run ?? ((command, args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
  const read = deps.read ?? ((path) => readFileSync(path, 'utf8'))
  const readBytes = deps.readBytes ?? ((path) => (existsSync(path) ? readFileSync(path) : null))
  if (!exists(appPath)) return [`built app not found at ${appPath}`]
  const problems = []
  try {
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath])
  } catch (error) {
    problems.push(`codesign --verify failed: ${error.message}`)
  }
  const hostPlist = join(appPath, 'Contents', 'Info.plist')
  const appexPlist = join(appPath, 'Contents', 'PlugIns', 'PoutineShareExtension.appex', 'Contents', 'Info.plist')
  if (!exists(hostPlist) || !exists(appexPlist)) {
    problems.push('host or share appex Info.plist is missing')
    return problems
  }
  const host = plistValue(read(hostPlist), 'CFBundleShortVersionString')
  const appex = plistValue(read(appexPlist), 'CFBundleShortVersionString')
  if (!host || host !== appex) problems.push(`appex version ${appex || '(missing)'} does not match host ${host || '(missing)'}`)
  const hostBuild = plistValue(read(hostPlist), 'CFBundleVersion')
  const appexBuild = plistValue(read(appexPlist), 'CFBundleVersion')
  if (!hostBuild || hostBuild !== appexBuild) problems.push(`appex build ${appexBuild || '(missing)'} does not match host ${hostBuild || '(missing)'}`)
  const appexPath = shareAppexPath(appPath)
  let entitlementsXml = ''
  try {
    entitlementsXml = String(run('/usr/bin/codesign', embeddedEntitlementsArgs(appexPath)) ?? '')
  } catch (error) {
    problems.push(`codesign could not read the appex entitlements: ${error.message}`)
  }
  problems.push(...shareAppexProblems({ executable: readBytes(join(appexPath, 'Contents', 'MacOS', 'PoutineShareExtension')), entitlementsXml, infoPlist: read(appexPlist) }))
  return problems
}

function readScanned(root, roots, extensions) {
  const files = []
  for (const file of walkRepoFiles(root, roots, { extensions })) {
    files.push({ rel: file.rel, text: readFileSync(file.path, 'utf8') })
  }
  return files
}

export function repoNonAppleCryptoHits(root = repo) {
  return nonAppleCryptoHits(readScanned(root, ['ios', 'mac', 'swift'], new Set(['.swift'])))
}

export function repoGitPushArgvHits(root = repo) {
  const files = readScanned(root, ['scripts', '.github'], new Set(['.mjs', '.js', '.yml', '.yaml', '.sh']))
  return gitPushArgvHits(files.filter((file) => !/\.(?:test|spec)\.[cm]?js$/u.test(file.rel)))
}

function main() {
  const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))
  const problems = releaseConfigProblems(pkg)
  const appPath = process.argv.find((arg) => arg.endsWith('.app'))
  if (appPath) problems.push(...builtAppProblems(appPath))
  else console.log('Release check: no .app path given, so codesign and appex version were not run.')
  if (process.env.POUTINE_NOTARIZE === '1') console.log('Release check: POUTINE_NOTARIZE=1, the afterSign finisher notarizes after the seal.')
  else console.log('Release check: notarization is off (POUTINE_NOTARIZE is unset).')
  if (problems.length) {
    for (const problem of problems) console.error(`Release check: ${problem}`)
    process.exit(1)
  }
  console.log('Mac release configuration is ready. Notarization runs only from the afterSign finisher.')
}

if (import.meta.main) main()
