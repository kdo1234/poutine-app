// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { at } from '../test/at';
// SYNC-5 (keep Apple frameworks behind a protocol in the shared Swift packages;
// docs/technical-guide.md#architecture-principles): the shared sync-core packages under swift/
// are meant to build wherever Swift does (Windows next). Code there that needs an Apple
// framework goes behind a framework-free protocol, with the Apple implementation in an adapter
// target the platform edge (the iOS app, the Mac helper, a test target) injects. This guard
// lists the Apple-framework imports of every target of those packages and checks:
//   - an adapter target imports only the framework it adapts, and no shared target but a test
//     target depends on an adapter (the edge injects it);
//   - every other target imports none. An adapter imports only the framework it adapts.

export const sharedSwiftPackages = ['swift/PoutineSyncCore', 'swift/PoutineGitCore', 'swift/PoutineIndexCore']

/** Modules that exist only on Apple platforms (Foundation, Dispatch and the Swift runtime's own modules build elsewhere). */
export const appleOnlyModules = new Set([
  'Accelerate', 'ActivityKit', 'AppIntents', 'AppKit', 'AuthenticationServices', 'AVFAudio', 'AVFoundation', 'BackgroundTasks',
  'CallKit', 'CloudKit', 'Combine', 'CommonCrypto', 'Contacts', 'CoreAudio', 'CoreBluetooth', 'CoreData', 'CoreGraphics',
  'CoreImage', 'CoreLocation', 'CoreMedia', 'CoreML', 'CoreMotion', 'CoreServices', 'CoreText', 'CoreVideo', 'CryptoKit', 'Darwin',
  'DeviceCheck', 'dnssd', 'EventKit', 'FoundationModels', 'GameController', 'HealthKit', 'ImageIO', 'Intents', 'IOKit',
  'JavaScriptCore', 'LocalAuthentication', 'MapKit', 'Metal', 'MobileCoreServices', 'MultipeerConnectivity', 'NaturalLanguage',
  'Network', 'NetworkExtension', 'ObjectiveC', 'os', 'OSLog', 'PassKit', 'Photos', 'PushKit', 'QuartzCore', 'Security', 'Speech',
  'SQLite3', 'StoreKit', 'SwiftUI', 'SystemConfiguration', 'UIKit', 'UniformTypeIdentifiers', 'UserNotifications', 'Vision',
  'WatchConnectivity', 'WebKit', 'WidgetKit',
])

/** Apple implementations behind a framework-free protocol, and the frameworks each may import. */
export const adapterTargets: Record<string, string[]> = {
  // JSBundleRuntime (PoutineJSHost) over JavaScriptCore: the merge engine's and the device index's runtime.
  PoutineJSHostJSC: ['JavaScriptCore'],
  // NWConnection / Bonjour. SyncTransport and the frame cipher stay in PoutineSyncCore.
  PoutineLanApple: ['Network', 'dnssd'],
  // SecItem. Secret bytes stay behind KeychainItemStore; key generation is swift-crypto.
  PoutineKeychainApple: ['Security'],
  // CIQRCodeGenerator. PairingQrRendering stays in PoutineSyncCore; the edge injects the renderer.
  PoutinePairingQRApple: ['CoreImage', 'CoreGraphics'],
  // Logger. PoutineLogBackend stays in PoutineLogging; the edge calls PoutineOSLog.install().
  PoutineLoggingOSLog: ['OSLog'],
  // BSD sockets for the chaos proxy. Test support only; no app target links it.
  PoutineChaosTestSupport: ['Darwin'],
  // open/openat with O_NOFOLLOW. InPlaceGitRestore stays in PoutineGitCore and takes the walk.
  PoutineGitRestoreApple: ['Darwin'],
  // realpath, open, and write for VaultPathContainment. The edge calls VaultPathPosix.install().
  PoutineVaultPathPosix: ['Darwin'],
  // NSItemProvider staging for the iOS and Mac Share extensions (SM3). Only the extensions' edge links it.
  PoutineShareStagingApple: ['UniformTypeIdentifiers'],
}

/** The one product target that is itself a platform edge, and the adapters it may link: the Linux remote-git executable installs the vault path files. */
const edgeExecutables: Record<string, string[]> = { PoutineGitRemote: ['PoutineVaultPathPosix'] }

/** No pre-rule Apple imports remain in the shared targets (SYNC-5). */
export const legacyTargets = new Set<string>()

/** The module of every `import` declaration (attributes and `import struct X.Y` kinds allowed; submodules count as their module). */
export function importedModules(source: string): string[] {
  const modules: string[] = []
  const declaration = /^[ \t]*(?:@[\w]+(?:\([^)]*\))?[ \t]+)*import[ \t]+(?:(?:typealias|struct|class|enum|protocol|let|var|func)[ \t]+)?([A-Za-z_]\w*)/gmu
  for (const match of source.replace(/\/\*[\s\S]*?\*\//gu, '').matchAll(declaration)) modules.push(at(match, 1))
  return modules
}

function swiftFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) return swiftFiles(path)
    return path.endsWith('.swift') ? [path] : []
  })
}

type TargetImports = { packagePath: string; target: string; imports: Array<{ file: string; module: string }> }

/** Every target (folder under Sources/) of the shared packages, with its Apple-only imports. */
export function sharedTargetImports(root = process.cwd()): TargetImports[] {
  return sharedSwiftPackages.flatMap((packagePath) => {
    const sources = join(root, packagePath, 'Sources')
    return readdirSync(sources).filter((name) => statSync(join(sources, name)).isDirectory()).map((target) => ({
      packagePath,
      target,
      imports: swiftFiles(join(sources, target)).flatMap((file) =>
        importedModules(readFileSync(file, 'utf8')).filter((module) => appleOnlyModules.has(module))
          .map((module) => ({ file: file.slice(root.length + 1), module }))),
    }))
  })
}

/** The call that starts at `start`, through its matching close paren. A later `#else` branch is not this declaration. */
function targetDeclaration(manifest: string, start: number): string {
  const open = manifest.indexOf('(', start)
  if (open < 0) return manifest.slice(start)
  let depth = 0
  let quote = ''
  for (let i = open; i < manifest.length; i++) {
    const ch = manifest[i]
    if (quote) {
      if (ch === '\\') { i += 1; continue }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === '\'') { quote = ch; continue }
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth === 0) return manifest.slice(start, i + 1)
    }
  }
  return manifest.slice(start)
}

/** The non-test targets of a Package.swift and the text of each declaration (its dependencies). */
export function packageTargets(manifest: string): Array<{ name: string; kind: string; body: string }> {
  const starts = [...manifest.matchAll(/\.(target|testTarget|executableTarget)\(\s*name:\s*"([^"]+)"/gu)]
  return starts.map((match) => ({
    kind: at(match, 1),
    name: at(match, 2),
    body: targetDeclaration(manifest, match.index ?? 0),
  }))
}

/** Apple C symbols the SDK exposes without an `import` line. Adapters may use them; shared targets may not. */
const appleSymbol = /\b(?:Sec[A-Z][A-Za-z0-9_]*|kSec[A-Za-z0-9_]*|errSec[A-Za-z0-9_]*|CC_[A-Za-z0-9_]+|nw_[a-z0-9_]+|os_log|OS_LOG_[A-Z0-9_]+)\b/gu

export function appleOnlySymbols(source: string): string[] {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/\/\/[^\n]*/gu, '')
    .replace(/"""[\s\S]*?"""/gu, '""')
    .replace(/"(?:\\.|[^"\\\n])*"/gu, '""')
  return [...code.matchAll(appleSymbol)].map((match) => match[0])
}

function legacyImportCount(targets: TargetImports[]): number {
  return targets.filter((target) => !(target.target in adapterTargets)).reduce((total, target) => total + target.imports.length, 0)
}

describe('SYNC-5 Apple frameworks behind a protocol in the shared Swift packages', () => {
  it('reads import declarations as Swift does', () => {
    expect(importedModules('import Foundation\n@preconcurrency import Network\nimport struct CryptoKit.SHA256\nimport CoreImage.CIFilterBuiltins\n  @_exported import OSLog\n')).toEqual(['Foundation', 'Network', 'CryptoKit', 'CoreImage', 'OSLog'])
    expect(importedModules('// import UIKit\n/* import AppKit */\nlet important = 1\n')).toEqual([])
  })

  it('finds the targets of every shared package (the scan is not empty)', () => {
    const names = sharedTargetImports().map((target) => target.target)
    for (const expected of ['PoutineSyncCore', 'PoutineJSHost', 'PoutineJSHostJSC', 'PoutineGitCore', 'PoutineIndexEngine', 'PoutineSQLite', 'PoutineVaultPathPosix']) expect(names).toContain(expected)
    // The import scan and the manifest parse must find real content, or the empty results below prove nothing.
    expect(sharedTargetImports().find((target) => target.target === 'PoutineVaultPathPosix')?.imports.map(({ module }) => module)).toContain('Darwin')
    const declared = sharedSwiftPackages.flatMap((packagePath) => packageTargets(readFileSync(join(packagePath, 'Package.swift'), 'utf8'))).map(({ name }) => name)
    for (const expected of ['PoutineSyncCore', 'PoutineGitRemote', 'PoutineVaultPathPosix']) expect(declared).toContain(expected)
  })

  it('imports Apple frameworks only in adapter targets and the Known gap targets', () => {
    const problems = sharedTargetImports().flatMap(({ target, imports }) => {
      if (target in adapterTargets) {
        return imports.filter(({ module }) => !at(adapterTargets, target).includes(module))
          .map(({ file, module }) => `${file}: the adapter ${target} imports ${module} (it adapts ${at(adapterTargets, target).join(', ')} only)`)
      }
      if (legacyTargets.has(target)) return []
      return imports.map(({ file, module }) => `${file}: ${target} must name no Apple framework, but imports ${module}. Put the ${module} code behind a protocol in a framework-free target and its implementation in an adapter target the platform edge injects (SYNC-5).`)
    })
    expect(problems).toEqual([])
  })

  it('reads a target declaration only, so the next platform branch is not a dependency', () => {
    const manifest = `#if os(Linux)
.target(name: "PoutineVaultPathPosix", dependencies: ["PoutineSyncCore"]),
#else
.library(name: "PoutineLanApple", targets: ["PoutineLanApple"]),
.testTarget(
  name: "PoutineSyncCoreTests",
  dependencies: ["PoutineLanApple"]
),
#endif
`
    const found = packageTargets(manifest)
    expect(found.map((target) => target.kind + ' ' + target.name)).toEqual(['target PoutineVaultPathPosix', 'testTarget PoutineSyncCoreTests'])
    expect(found[0]?.body).not.toContain('PoutineLanApple')
    expect(found[1]?.body).toContain('"PoutineLanApple"')
  })

  it('injects adapters at the platform edge: no shared target but a test target depends on one', () => {
    const problems = sharedSwiftPackages.flatMap((packagePath) =>
      packageTargets(readFileSync(join(packagePath, 'Package.swift'), 'utf8'))
        .filter(({ kind, name }) => kind !== 'testTarget' && !(name in adapterTargets))
        .flatMap(({ name, body }) => Object.keys(adapterTargets).filter((adapter) => body.includes(`"${adapter}"`) && !edgeExecutables[name]?.includes(adapter))
          .map((adapter) => `${packagePath}/Package.swift: ${name} depends on the adapter ${adapter}; take the protocol (PoutineJSHost) and let the platform edge inject the implementation (SYNC-5).`)))
    expect(problems).toEqual([])
  })

  it('reads Apple C symbols and ignores comments', () => {
    expect(appleOnlySymbols('let status = SecRandomCopyBytes(kSecRandomDefault, 1, &bytes)\n// SecItemCopyMatching\n')).toEqual(['SecRandomCopyBytes', 'kSecRandomDefault'])
  })

  it('names no Apple C symbol outside an adapter target', () => {
    const problems = sharedSwiftPackages.flatMap((packagePath) => {
      const sources = join(packagePath, 'Sources')
      return readdirSync(sources).filter((name) => statSync(join(sources, name)).isDirectory() && !(name in adapterTargets)).flatMap((target) =>
        swiftFiles(join(sources, target)).flatMap((path) =>
          appleOnlySymbols(readFileSync(path, 'utf8')).map((symbol) => `${path}: ${symbol} is an Apple framework symbol in ${target}. Use a portable Swift API, or move the call into an adapter target (SYNC-5).`)))
    })
    expect(problems).toEqual([])
  })

  it('imports no Apple framework outside the adapter targets', () => {
    const targets = sharedTargetImports()
    const measured = legacyImportCount(targets)
    const breakdown = targets.filter((target) => target.imports.length > 0 && !(target.target in adapterTargets))
      .map((target) => `${target.target} ${target.imports.length}`).join(', ')
    expect(measured, `SYNC-5: ${measured} Apple import(s) outside an adapter (${breakdown}). Put the framework behind a protocol and its implementation in an adapter target.`).toBe(0)
  })
})
