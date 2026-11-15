#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// Opt-in (needs `out/` built: `npx electron-vite build`): `npm run index-service:asar-smoke`.
// Packaged-style check: the built index service (out/main) forked from INSIDE an app.asar,
// its worker threads started from inside the asar, node:sqlite opening a file outside it.
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

const repo = resolve(process.argv[2] ?? process.cwd())
if (!existsSync(join(repo, 'out', 'main', 'indexService.js'))) {
  console.error('asar-smoke: out/main/indexService.js is missing; build first with `npx electron-vite build`.')
  process.exit(2)
}
const require = createRequire(join(repo, 'package.json'))
const asar = require('@electron/asar')
const electron = require('electron')
const stage = join(repo, 'out', 'asar-smoke')
rmSync(stage, { recursive: true, force: true })
const app = join(stage, 'app')
mkdirSync(join(app, 'out'), { recursive: true })
cpSync(join(repo, 'out', 'main'), join(app, 'out', 'main'), { recursive: true })
writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'asar-smoke', type: 'module', main: 'smoke.js' }))
writeFileSync(join(app, 'smoke.js'), `
import { app, utilityProcess, MessageChannelMain } from 'electron'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
const here = dirname(fileURLToPath(import.meta.url))
const out = (line) => process.stdout.write(line + '\\n')
app.whenReady().then(() => {
  const folder = mkdtempSync(join(tmpdir(), 'asar-smoke-userdata-'))
  const vault = mkdtempSync(join(tmpdir(), 'asar-smoke-vault-'))
  mkdirSync(join(vault, 'settings'))
  writeFileSync(join(vault, 'settings', 'settings.yaml'), 'format: poutine.settings.v1\\nvaultId: vault_smoke\\n')
  mkdirSync(join(vault, 'task'))
  writeFileSync(join(vault, 'task', 'task_smoke.toml'), 'format = "poutine.task.v1"\\nid = "task_smoke"\\ncreatedAt = 2026-09-20T09:00:00.000Z\\nupdatedAt = 2026-09-20T09:00:00.000Z\\npinned = false\\narchived = false\\nname = "Asar smoke task"\\nsequence = 0\\nstatus = "open"\\nassignees = []\\nurgent = false\\nsourceQuoteText = ""\\nrecurrence = ""\\n')
  out('service path: ' + join(here, 'out/main/indexService.js'))
  const child = utilityProcess.fork(join(here, 'out/main/indexService.js'), [], { serviceName: 'asar smoke', stdio: 'inherit' })
  const { port1, port2 } = new MessageChannelMain()
  port2.on('message', (event) => {
    out('read: ' + JSON.stringify(event.data))
    child.kill()
    app.quit()
  })
  port2.start()
  child.on('message', (event) => {
    out('event: ' + JSON.stringify(event).slice(0, 300))
    if (event.type === 'ready') {
      child.postMessage({ type: 'open-vault', requestId: 1, vaultId: 'vault_smoke', root: vault })
      child.postMessage({ type: 'rebuild', requestId: 2, vaultId: 'vault_smoke', root: vault, head: null })
      child.postMessage({ type: 'connect', portId: 'smoke', vaultIds: ['vault_smoke'] }, [port1])
    }
    if (event.type === 'reply' && event.requestId === 2) port2.postMessage({ type: 'read', id: 1, op: 'queryListRows', args: [{ kind: 'task', page: { limit: 5, offset: 0 } }], scope: 'vault_smoke' })
  })
  child.on('exit', (code) => out('service exit ' + code))
  child.postMessage({ type: 'start', folder })
  setTimeout(() => { out('TIMEOUT'); app.exit(2) }, 20000)
})
`)
const archive = join(stage, 'app.asar')
await asar.createPackage(app, archive)
rmSync(app, { recursive: true, force: true })
const result = spawnSync(electron, [archive], { encoding: 'utf8', env: { ...process.env, ELECTRON_ENABLE_LOGGING: '0' }, timeout: 30000 })
process.stdout.write(result.stdout)
process.stderr.write(splitLines(result.stderr).filter((line) => !/GPU|gpu|ContextResult|SharedImage/.test(line)).join('\n'))
console.log('electron exit', result.status)
rmSync(stage, { recursive: true, force: true })
