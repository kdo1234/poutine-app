#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SHARE_ENTITLEMENTS, codesignArgs, embeddedEntitlementsArgs, shareAppexProblems, teamEntitlementsFiles } from './mac-sign.mjs'
import { expandTeamPrefix, readAppleTeam, signingLocalXcconfigRel } from './lib/signingTeam.mjs'
import { marketingVersion, readBuildNumber, stampInfoPlist } from './lib/versionSource.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const sourceDir = join(root, 'mac', 'ShareExtension')
const buildDir = join(sourceDir, '.build')
const bundlePath = join(buildDir, 'PoutineShareExtension.appex')
const contentsDir = join(bundlePath, 'Contents')
const macOSDir = join(contentsDir, 'MacOS')
const executablePath = join(macOSDir, 'PoutineShareExtension')
const infoPlist = join(sourceDir, 'Info.plist')

function run(command, args, options = {}) {
  return execFileSync(command, args, { stdio: 'inherit', ...options })
}

function output(command, args) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}

function signingIdentity() {
  const explicit = process.env.POUTINE_SHARE_EXTENSION_SIGN_IDENTITY?.trim()
  if (explicit) return explicit
  let listing = ''
  try {
    listing = output('security', ['find-identity', '-v', '-p', 'codesigning'])
  } catch {
    // best-effort: a codesign identity lookup that fails means there is no identity
    return null
  }
  const rows = [...listing.matchAll(/\)\s+([0-9A-F]{40})\s+"([^"]+)"/g)].map((match) => ({
    hash: match[1],
    name: match[2],
  }))
  return (
    rows.find((row) => row.name.startsWith('Developer ID Application'))
    ?? rows.find((row) => row.name.startsWith('Apple Development'))
    ?? rows[0]
  )?.hash ?? null
}

rmSync(bundlePath, { recursive: true, force: true })
mkdirSync(macOSDir, { recursive: true })
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
// The builder's team fills the app group (Info.plist's PoutineAppGroupIdentifier and the entitlements); none is committed.
const team = readAppleTeam(root)
const stamped = stampInfoPlist(readFileSync(infoPlist, 'utf8'), marketingVersion(pkg), readBuildNumber(root))
writeFileSync(join(contentsDir, 'Info.plist'), team ? expandTeamPrefix(stamped, team) : stamped)
const privacyManifest = join(sourceDir, 'PrivacyInfo.xcprivacy')
// In Contents/Resources, as the host's (package.json extraResources): codesign refuses a plain file at the Contents root.
if (existsSync(privacyManifest)) {
  mkdirSync(join(contentsDir, 'Resources'), { recursive: true })
  cpSync(privacyManifest, join(contentsDir, 'Resources', 'PrivacyInfo.xcprivacy'))
}

console.log('[mac-share-extension] swift build PoutineShareExtension')
// The executable product (mac/ShareExtension/Package.swift); an old build's file never stands in for this one.
const builtExecutable = join(sourceDir, '.build', 'release', 'PoutineShareExtension')
rmSync(builtExecutable, { force: true })
run('swift', ['build', '--package-path', sourceDir, '-c', 'release', '--product', 'PoutineShareExtension'])
cpSync(builtExecutable, executablePath)

const identity = signingIdentity()
const signed = Boolean(identity && team)
if (!signed) {
  console.warn(identity
    ? `[mac-share-extension] No Apple team (${signingLocalXcconfigRel} or POUTINE_APPLE_TEAM_ID); leaving the extension ad-hoc signed with no app group.`
    : '[mac-share-extension] No signing identity found; leaving the extension ad-hoc signed.')
  console.warn('[mac-share-extension] macOS share extensions require signing and app-group entitlement in packaged builds.')
} else {
  console.log(`[mac-share-extension] codesign ${identity}`)
  // Offline local build. scripts/mac-sign.mjs signs it again with a secure timestamp
  // when electron-builder signs the packaged app.
  run('/usr/bin/codesign', codesignArgs({
    identity,
    entitlementsPath: teamEntitlementsFiles({ repoRoot: root, team, outDir: buildDir })(SHARE_ENTITLEMENTS),
    targetPath: bundlePath,
    secureTimestamp: false,
  }))
}

if (!existsSync(executablePath)) {
  console.error(`[mac-share-extension] expected executable missing at ${executablePath}`)
  process.exit(1)
}
// The binary is an executable and, once signed, carries the sandbox and the app group its Info.plist names.
const problems = shareAppexProblems({
  executable: readFileSync(executablePath),
  entitlementsXml: signed ? output('/usr/bin/codesign', embeddedEntitlementsArgs(bundlePath)) : null,
  infoPlist: readFileSync(join(contentsDir, 'Info.plist'), 'utf8'),
})
if (problems.length) {
  for (const problem of problems) console.error(`[mac-share-extension] ${problem}`)
  process.exit(1)
}
console.log(`[mac-share-extension] built ${bundlePath}`)
