#!/usr/bin/env node
/**
 * Merge PoutineVaultPathApple and PoutineVaultPathLinux into PoutineVaultPathPosix:
 * the renames only. The merged source file, the package manifests' branch layout,
 * the guards' duplicate entries and the docs prose are edited by hand.
 * The old names are dropped. There is no alias.
 *
 *   node scripts/dev/codemods/merge-posix-vault-paths.mjs
 *   node scripts/dev/codemods/merge-posix-vault-paths.mjs --write
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const oldSource = 'swift/PoutineSyncCore/Sources/PoutineVaultPath(?:Apple/DarwinVaultPathFiles|Linux/LinuxVaultPathFiles)\\.swift'
const renames = [
  [new RegExp(oldSource, 'gu'), 'swift/PoutineSyncCore/Sources/PoutineVaultPathPosix/PosixVaultPathFiles.swift'],
  [/PoutineVaultPath(?:Apple|Linux)\b/gu, 'PoutineVaultPathPosix'],
  [/(?:Darwin|Linux)VaultPathPosix\b/gu, 'VaultPathPosix'],
]

const write = process.argv.includes('--write')
const files = [
  '.swiftlint.yml',
  'docs/architecture/concern-owners.md',
  'docs/architecture/path-safety.md',
  'docs/desktop-linux-windows.md',
  'docs/technical-guide.md',
  'ios/PoutineMobileCore/Package.swift',
  'ios/PoutinePlugins/Package.swift',
  'ios/PoutinePlugins/Sources/PoutinePlugins/PoutineProcessOwners.swift',
  'mac/BluetoothSyncHelper/Package.swift',
  'mac/BluetoothSyncHelper/Sources/PoutineBluetoothSyncHelperCore/MacSyncAppleEdge.swift',
  'scripts/check-concern-owners.mjs',
  'src/tests/concernOwners.test.ts',
  'src/tests/swift-apple-framework-guard.test.ts',
  'swift/PoutineGitCore/Package.swift',
  'swift/PoutineSyncCore/Package.swift',
  'swift/PoutineSyncCore/Sources/PoutineSyncCore/VaultPathContainment.swift',
  'swift/PoutineSyncCore/Tests/PoutineSyncCoreTests/VaultPathContainmentTests.swift',
]

for (const rel of files) {
  const file = path.join(repoRoot, rel)
  let text = fs.readFileSync(file, 'utf8')
  let count = 0
  for (const [pattern, replacement] of renames) {
    text = text.replace(pattern, () => {
      count += 1
      return replacement
    })
  }
  console.log(`${rel}: ${count}`)
  if (write) fs.writeFileSync(file, text)
}
if (!write) console.log('dry run; pass --write to change the files')
