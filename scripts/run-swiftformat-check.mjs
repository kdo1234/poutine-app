#!/usr/bin/env node
import { listCheckedSwiftFiles } from './lib/swiftFiles.mjs'
import { runOrExit } from './lib/runWithTimeout.mjs'

const repoRoot = process.cwd()
const files = listCheckedSwiftFiles(repoRoot)

if (files.length === 0) process.exit(0)

await runOrExit('swiftformat', ['--lint', '--config', '.swiftformat', ...files], { cwd: repoRoot })
