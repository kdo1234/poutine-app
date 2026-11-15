#!/usr/bin/env node
// Build and launch the desktop app against a throwaway profile and vault.
// Never touches ~/Library/Application Support/Poutine or any real vault.
//
//   npm run dev:temp                       fresh temp profile + empty vault, DevTools on :9333
//   npm run dev:temp -- --no-build         skip electron-vite build
//   npm run dev:temp -- --profile DIR      reuse a profile dir (e.g. to relaunch the same session)
//   npm run dev:temp -- --vault DIR        open this vault instead of <profile>/Documents/TempVault
//   npm run dev:temp -- --seed             fill the (empty) vault with tests/fixtures/demo-vault first
//
// The invariant monitors run in it (violations: window.__poutineInvariantViolations, and
// `npm run invariants:check -- --vault <vault>`).
//
// Drive it with: node scripts/cdp-run.mjs <steps.mjs>   (see that file)
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { seedDemoVault } from './lib/demoVault.mjs'

const args = process.argv.slice(2)
const flag = (name) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
const profileDir = resolve(flag('--profile') ?? process.env.POUTINE_PROFILE_DIR ?? mkdtempSync(join(tmpdir(), 'poutine-profile-')))
const vaultPath = resolve(flag('--vault') ?? process.env.POUTINE_VAULT ?? join(profileDir, 'Documents', 'TempVault'))
const debugPort = flag('--port') ?? process.env.POUTINE_REMOTE_DEBUG_PORT ?? '9333'
mkdirSync(vaultPath, { recursive: true })
if (args.includes('--seed')) {
  const seeded = seedDemoVault(vaultPath)
  console.log(`[dev:temp] seeded ${seeded.length} demo vault files`)
}

if (!args.includes('--no-build')) {
  for (const [command, commandArgs] of [['npm', ['run', 'mac:helper:ensure']], ['npx', ['electron-vite', 'build']]]) {
    const result = spawnSync(command, commandArgs, { stdio: 'inherit', shell: false })
    if (result.status !== 0) process.exit(result.status ?? 1)
  }
}

console.log(`[dev:temp] profile: ${profileDir}`)
console.log(`[dev:temp] vault:   ${vaultPath}`)
console.log(`[dev:temp] DevTools: http://127.0.0.1:${debugPort}`)

// Chromium's mock keychain, as in the e2e harness: a throwaway profile never reads or prompts
// for a login-Keychain item. A read waiting on an unanswered Keychain prompt also blocked the
// app's quit for good (QUIT-HANG).
const child = spawn(join('node_modules', '.bin', 'electron'), ['.', '--use-mock-keychain'], {
  stdio: 'inherit',
  // Temp-profile runs are automation/dev: open on the secondary display, not the owner's main screen,
  // without taking keyboard focus (click the window to type in it).
  // The debug-only invariant monitors run too (docs/testing-strategy.md); POUTINE_INVARIANTS=0 turns them off.
  env: { POUTINE_WINDOW_DISPLAY: 'secondary', POUTINE_WINDOW_INACTIVE: '1', POUTINE_INVARIANTS: '1', ...process.env, POUTINE_PROFILE_DIR: profileDir, POUTINE_VAULT: vaultPath, POUTINE_REMOTE_DEBUG_PORT: debugPort },
})
child.on('exit', (code) => process.exit(code ?? 0))
