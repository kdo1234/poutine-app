import { runWithTimeout } from './lib/runWithTimeout.mjs'
import { shouldBuildMacHelpers } from './macHelpers.mjs'

const steps = [
  ['scripts/build-lan-helper.mjs', '--release'],
  ['scripts/build-speech-helper.mjs'],
  ['scripts/build-sandbox-helper.mjs'],
]

if (!shouldBuildMacHelpers()) process.exit(0)

for (const args of steps) {
  const result = await runWithTimeout(process.execPath, args, { timeoutMs: Infinity, stdio: 'inherit' })
  if ((result.status ?? 1) !== 0) process.exit(result.status ?? 1)
}
