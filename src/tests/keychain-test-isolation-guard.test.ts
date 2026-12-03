// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
// Tests never touch the real Keychain (a standing rule; a test run once wrote the login Keychain).
// Every keychain item a Swift test stores goes through `KeychainItemStore(backend:)` over an
// in-memory backend (`MemoryKeychainBackend`). This guard fails a Swift test file that calls
// SecItem itself, reaches the real Keychain (`SecurityKeychainBackend`, `KeychainItems.`,
// `KeychainItemStore.shared`, an app wrapper bound to it), or builds a keychain store without
// passing its `items:`, or reads and writes the real UserDefaults (the iOS fresh-install marker
// is injected: `FreshInstallMarker`); and production code that calls SecItem outside the one
// backend, or names the real Keychain anywhere but its owner module and the one iOS binding
// (`DeviceKeychain.items`): every app keychain item goes through the shared stores over it.

const swiftRoots = ['swift', 'ios', 'mac']
const skipDirs = new Set(['.build', 'DerivedData', 'node_modules', 'Pods', '.swiftpm', 'build'])
const secItemOwner = 'swift/PoutineSyncCore/Sources/PoutineKeychainApple/KeychainItems.swift'
const keychainModule = 'swift/PoutineSyncCore/Sources/PoutineKeychainApple/'
const iosKeychainBinding = 'ios/PoutinePlugins/Sources/PoutinePlugins/DeviceKeychain.swift'

const secItemCall = /\bSecItem(?:Add|Update|Delete|CopyMatching)\s*\(/gu
const realKeychain = /\bSecurityKeychainBackend\b|\bKeychainItems\.|\bKeychainItemStore\.shared\b|\bPairingTrustKeychainStore\b|\bKeychainTrustedDeviceStore\s*\(/gu
const realDefaults = /\bUserDefaults\.standard\b/gu
const productionRealKeychain = /\bSecurityKeychainBackend\b|\bKeychainItems\.|\bKeychainItemStore\.shared\b/gu
const keychainStoreInit = /\b(?:PairingTrustStoreManager|KeychainPairingTrustStore|KeychainDeviceKeyStore)\s*\(/gu

export function isSwiftTestPath(path: string) {
  return /(?:^|\/)[A-Za-z]*Tests?\//u.test(path) || /Tests\.swift$/u.test(path)
}

function callArguments(text: string, openParen: number) {
  let depth = 0
  for (let index = openParen; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1
    else if (text[index] === ')' && (depth -= 1) === 0) return text.slice(openParen, index + 1)
  }
  return text.slice(openParen)
}

/** What in one Swift file could reach the real Keychain: test files only through the fake, production only through the backend. */
export function keychainTestViolations(path: string, text: string): string[] {
  const code = text.split('\n').filter((line) => !/^\s*\/\//u.test(line)).join('\n')
  if (!isSwiftTestPath(path)) {
    const secItems = path === secItemOwner ? [] : [...code.matchAll(secItemCall)]
    const realStore = path.startsWith(keychainModule) || path === iosKeychainBinding ? [] : [...code.matchAll(productionRealKeychain)]
    return [...secItems, ...realStore].map((match) => `${path}: ${match[0]}`)
  }
  const found = [...code.matchAll(secItemCall), ...code.matchAll(realKeychain), ...code.matchAll(realDefaults)].map((match) => `${path}: ${match[0]}`)
  for (const match of code.matchAll(keychainStoreInit)) {
    const args = callArguments(code, (match.index ?? 0) + match[0].length - 1)
    if (!/\bitems\s*:/u.test(args)) found.push(`${path}: ${match[0]}… without items:`)
  }
  return found
}

function swiftFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (skipDirs.has(name)) return []
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return swiftFiles(path)
    return name.endsWith('.swift') ? [path.split(sep).join('/')] : []
  })
}

describe('Swift tests never touch the real Keychain', () => {
  it('no Swift test reaches SecItem or the real Keychain, and only the backend calls SecItem', () => {
    const files = swiftRoots.flatMap(swiftFiles)
    expect(files.filter(isSwiftTestPath).length).toBeGreaterThan(50)
    // The pattern must still find the owner's real calls, or the empty result proves nothing.
    expect(readFileSync(secItemOwner, 'utf8').match(secItemCall)).not.toBeNull()
    expect(files.flatMap((path) => keychainTestViolations(path, readFileSync(path, 'utf8')))).toEqual([])
  })

  it.each([
    ['a SecItem call', 'SecItemAdd(item as CFDictionary, nil)\n'],
    ['the real backend', 'let items = KeychainItemStore(backend: SecurityKeychainBackend())\n'],
    ['the shared accessor', 'try KeychainItems.save(account: "a", data: Data())\n'],
    ['the shared store', 'let items = KeychainItemStore.shared\n'],
    ['a trust store on the real Keychain', 'let manager = PairingTrustStoreManager(accountBase: base)\n'],
    ['a device key store on the real Keychain', 'let keys = KeychainDeviceKeyStore(signingAccount: "s", agreementAccount: "a")\n'],
    ['the iOS app wrapper', 'let store = try PairingTrustKeychainStore.load()\n'],
    ['the real UserDefaults', 'UserDefaults.standard.removeObject(forKey: marker)\n'],
  ])('fails a test file that uses %s', (_name, text) => {
    expect(keychainTestViolations('swift/PoutineSyncCore/Tests/PoutineSyncCoreTests/X.swift', text)).toHaveLength(1)
  })

  it('passes a test on the in-memory backend and fails production SecItem outside the backend', () => {
    const fake = 'let items = KeychainItemStore(backend: MemoryKeychainBackend())\nlet manager = PairingTrustStoreManager(\n  accountBase: base, items: items)\n'
    expect(keychainTestViolations('ios/PoutineMobileCore/Tests/PoutineMobileCoreTests/X.swift', fake)).toEqual([])
    expect(keychainTestViolations('ios/PoutinePlugins/Sources/PoutinePlugins/X.swift', 'SecItemDelete(query as CFDictionary)\n')).toHaveLength(1)
    expect(keychainTestViolations(secItemOwner, 'SecItemDelete(query as CFDictionary)\n')).toEqual([])
  })

  it.each([
    ['the shared accessor', 'try KeychainItems.save(account: key, data: data)\n'],
    ['the shared store', 'let data = try KeychainItemStore.shared.load(account: key)\n'],
    ['the real backend', 'let items = KeychainItemStore(backend: SecurityKeychainBackend())\n'],
  ])('fails production code outside the keychain module and the iOS binding that names %s', (_name, text) => {
    expect(keychainTestViolations('ios/PoutinePlugins/Sources/PoutinePlugins/PoutineSecurityPlugin.swift', text)).toHaveLength(1)
    expect(keychainTestViolations(iosKeychainBinding, text)).toEqual([])
    expect(keychainTestViolations(`${keychainModule}KeychainDeviceKeyStore.swift`, text)).toEqual([])
  })
})
