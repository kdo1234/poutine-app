#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { swiftBin } from './lib/systemBins.mjs'
import { runOrExit } from './lib/runWithTimeout.mjs'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const repoRoot = process.cwd()

const packages = [
  {
    path: 'swift/PoutineSyncCore',
  },
  {
    path: 'swift/PoutineGitCore',
  },
  {
    path: 'ios/PoutineMobileCore',
  },
  {
    path: 'mac/BluetoothSyncHelper',
  },
]

const version = spawnSync('periphery', ['version'], { encoding: 'utf8' })
if (version.error?.code === 'ENOENT') {
  console.error('Periphery is not installed. Install it with: brew install peripheryapp/periphery/periphery')
  process.exit(127)
}
if (version.status !== 0) {
  if (version.stderr) process.stderr.write(version.stderr)
  process.exit(version.status ?? 1)
}

for (const entry of packages) {
  const packageRoot = resolve(repoRoot, entry.path)
  console.log(`\n> periphery scan ${entry.path}`)
  // The default SwiftPM build system writes its index store where Periphery does not look, so build
  // with the native one and point Periphery at that store. Tests are indexed (a declaration only a test
  // reads is marked `// periphery:ignore - <why>`) but not reported.
  const built = spawnSync(swiftBin, ['build', '--build-system', 'native', '--build-tests', '--disable-automatic-resolution'], { cwd: packageRoot, encoding: 'utf8' })
  if (built.status !== 0) {
    process.stderr.write(built.stdout + built.stderr)
    process.exit(built.status ?? 1)
  }
  await runOrExit(
    'periphery',
    [
      'scan',
      '--quiet',
      '--strict',
      '--retain-public',
      '--retain-codable-properties',
      '--retain-objc-accessible',
      '--disable-redundant-public-analysis',
      '--format',
      'xcode',
      '--disable-update-check',
      '--skip-build',
      '--index-store-path',
      '.build/debug/index/store',
      '--report-exclude',
      '**/Tests/**',
      '--report-exclude',
      '**/*.generated.swift',
      '--retain-unused-protocol-func-params',
      // iOS-only code (`#if canImport(WatchConnectivity)`) is not compiled on a Mac host, so its imports look unused.
      '--disable-unused-import-analysis',
    ],
    { cwd: packageRoot },
  )
}
