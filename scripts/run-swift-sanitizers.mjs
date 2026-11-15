#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { swiftBin } from './lib/systemBins.mjs'
import { swiftTestArgs } from './lib/swiftSelection.mjs'

const packagePaths = [
  'swift/PoutineSyncCore',
  'swift/PoutineGitCore',
  'swift/PoutineIndexCore',
  'ios/PoutineMobileCore',
]

const sanitizers = ['address', 'thread']

for (const packagePath of packagePaths) {
  for (const sanitizer of sanitizers) {
    console.log(`\n== swift test --package-path ${packagePath} --sanitize=${sanitizer} ==`)
    const result = spawnSync(
      swiftBin,
      swiftTestArgs(packagePath, [`--sanitize=${sanitizer}`]),
      { stdio: 'inherit' }
    )
    if (result.status !== 0) {
      process.exit(result.status ?? 1)
    }
  }
}
