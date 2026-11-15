/**
 * Post-cap-sync patch for iOS.
 *
 * `cap sync ios` regenerates two files that need project-specific overrides:
 *
 *  1. ios/App/App/App/capacitor.config.json
 *     - packageClassList: Capacitor CLI only scans npm packages; our custom
 *       PoutinePlugins is a local SPM package and won't be discovered.
 *       Without this list, autoRegisterPlugins=true causes registerPluginType()
 *       to be a no-op, so no native plugin calls reach Swift.
 *     - loggingBehavior 'none': Capacitor's debug logging prints plugin
 *       results, including the LAN pairing code (SEC-5).
 *     (scripts/lib/iosCapacitorConfig.mjs)
 *
 *  2. ios/App/App/CapApp-SPM/Package.swift
 *     - Capacitor CLI writes swift-tools-version: 5.9 with .iOS(.v26), but:
 *       (a) v26 is not available in PackageDescription 5.9
 *       (b) We target iOS 17+ for simulator/device compatibility
 *     Fixed to swift-tools-version: 6.0 with .iOS(.v17).
 *
 *  3. ios/App/App/App/Info.plist
 *     - UIFileSharingEnabled and LSSupportsOpeningDocumentsInPlace stay false: only
 *       Poutine writes the vault (STORE-9), so the Files app must not edit it in place.
 *       `cap sync` does not write these keys today; this keeps them off if anything does.
 *     (scripts/lib/iosInfoPlist.mjs)
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { patchedCapacitorConfig } from './lib/iosCapacitorConfig.mjs'
import { withoutVaultFileSharing } from './lib/iosInfoPlist.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')

// --- 1. Patch capacitor.config.json ------------------------------------------
const capConfigPath = resolve(root, 'ios/App/App/App/capacitor.config.json')
const capConfig = JSON.parse(readFileSync(capConfigPath, 'utf8'))
const patchedCapConfig = patchedCapacitorConfig(capConfig, process.env)
if (capConfig.server && !patchedCapConfig.server) console.log('[patch-ios-config] removed Capacitor live server URL for bundled mobile build')
writeFileSync(capConfigPath, JSON.stringify(patchedCapConfig, null, '\t') + '\n')
console.log('[patch-ios-config] packageClassList and loggingBehavior=none patched in capacitor.config.json')

// --- 2. Patch CapApp-SPM/Package.swift ---------------------------------------
const pkgSwiftPath = resolve(root, 'ios/App/App/CapApp-SPM/Package.swift')
let pkgSwift = readFileSync(pkgSwiftPath, 'utf8')
let changed = false

// Fix tools version (Capacitor CLI writes 5.9, we need 6.0+)
const patchedVersion = pkgSwift.replace(/\/\/ swift-tools-version: \S+/, '// swift-tools-version: 6.0')
if (patchedVersion !== pkgSwift) {
  pkgSwift = patchedVersion
  changed = true
  console.log('[patch-ios-config] swift-tools-version patched to 6.0 in CapApp-SPM/Package.swift')
}

// Fix iOS deployment target (Capacitor CLI may write .v26 which requires newer PackageDescription)
const patchedPlatform = pkgSwift.replace(/\.iOS\(\.v\d+\)/, '.iOS(.v17)')
if (patchedPlatform !== pkgSwift) {
  pkgSwift = patchedPlatform
  changed = true
  console.log('[patch-ios-config] iOS deployment target patched to .v17 in CapApp-SPM/Package.swift')
}

if (changed) {
  writeFileSync(pkgSwiftPath, pkgSwift)
} else {
  console.log('[patch-ios-config] CapApp-SPM/Package.swift already correct')
}

// --- 3. Keep the vault out of the Files app (Info.plist) ----------------------
const infoPlistPath = resolve(root, 'ios/App/App/App/Info.plist')
const infoPlist = readFileSync(infoPlistPath, 'utf8')
const patchedInfoPlist = withoutVaultFileSharing(infoPlist)
if (patchedInfoPlist !== infoPlist) {
  writeFileSync(infoPlistPath, patchedInfoPlist)
  console.log('[patch-ios-config] UIFileSharingEnabled and LSSupportsOpeningDocumentsInPlace set to false in Info.plist')
} else {
  console.log('[patch-ios-config] Info.plist already keeps the vault out of the Files app')
}
