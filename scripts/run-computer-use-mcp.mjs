#!/usr/bin/env node
import { spawn } from 'node:child_process'
import path from 'node:path'

const clientPath = path.join(
  path.sep,
  'Applications',
  'Codex.app',
  'Contents',
  'Resources',
  'plugins',
  'openai-bundled',
  'plugins',
  'computer-use',
  'Codex Computer Use.app',
  'Contents',
  'SharedSupport',
  'SkyComputerUseClient.app',
  'Contents',
  'MacOS',
  'SkyComputerUseClient',
)

const child = spawn(clientPath, process.argv.slice(2), { stdio: 'inherit' })

child.on('error', (error) => {
  console.error(error.message)
  process.exit(1)
})

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
    return
  }
  process.exit(code ?? 0)
})
