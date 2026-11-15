#!/usr/bin/env node
import { listCheckedSwiftFiles } from './lib/swiftFiles.mjs'
import { runOrExit } from './lib/runWithTimeout.mjs'

const repoRoot = process.cwd()
const swiftFiles = listCheckedSwiftFiles(repoRoot)

const env = { ...process.env, SCRIPT_INPUT_FILE_COUNT: String(swiftFiles.length) }
swiftFiles.forEach((file, index) => {
  env[`SCRIPT_INPUT_FILE_${index}`] = file
})

await runOrExit('swiftlint', ['lint', '--config', '.swiftlint.yml', '--strict', '--quiet', '--use-script-input-files'], { cwd: repoRoot, env })
await runOrExit(process.execPath, ['scripts/audit-swift-safety.mjs'], { cwd: repoRoot })
