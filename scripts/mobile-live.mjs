#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { gitBin } from './lib/gitBin.mjs'
import { localNetworkHost } from './build-mode.mjs'

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', env })
    child.on('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} ${args.join(' ')} exited with ${code}`))
    })
    child.on('error', reject)
  })
}

function gitValue(args) {
  const result = spawnSync(gitBin, args, {
    stdio: 'pipe',
    encoding: 'utf8',
    shell: false,
  })
  return result.status === 0 ? result.stdout.trim() : ''
}

async function waitForServer(url, timeoutMs = 20_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url)
      if (response.ok || response.status < 500) return
    } catch {
      // best-effort: retry until timeout.
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Timed out waiting for mobile dev server at ${url}`)
}

const host = process.env.POUTINE_CAP_HOST || localNetworkHost()
const port = Number(process.env.POUTINE_CAP_PORT || 5173)
const serverUrl = `http://${host}:${port}`
const gitBranch = process.env.VITE_POUTINE_GIT_BRANCH || gitValue(['branch', '--show-current']) || gitValue(['rev-parse', '--abbrev-ref', 'HEAD'])
const env = {
  ...process.env,
  POUTINE_MOBILE_ENV: 'dev',
  POUTINE_CAP_LIVE: '1',
  POUTINE_CAP_SERVER_URL: serverUrl,
  VITE_POUTINE_BUILD_MODE: 'dev-live',
  VITE_POUTINE_BUILD_SERVER_URL: serverUrl,
  VITE_POUTINE_GIT_SHA: process.env.VITE_POUTINE_GIT_SHA || '',
  VITE_POUTINE_GIT_BRANCH: gitBranch,
  VITE_POUTINE_BUILT_AT: new Date().toISOString(),
}

console.log(`[mobile-live] starting Vite mobile dev server at ${serverUrl}`)
const vite = spawn('npx', ['vite', '--config', 'vite.mobile.config.ts', '--host', '0.0.0.0', '--port', String(port)], {
  stdio: 'inherit',
  env,
})

let shuttingDown = false
function stopVite() {
  if (shuttingDown) return
  shuttingDown = true
  vite.kill('SIGTERM')
}
process.on('SIGINT', () => { stopVite(); process.exit(130) })
process.on('SIGTERM', () => { stopVite(); process.exit(143) })

try {
  await waitForServer(serverUrl)
  await run('npx', ['cap', 'sync', 'ios'], env)
  await run(process.execPath, ['scripts/patch-ios-config.mjs'], env)
  await run('npx', ['cap', 'run', 'ios', '--no-sync', '--live-reload', '--host', host, '--port', String(port)], env)
  console.log('[mobile-live] simulator launched; keep this process running for live reload.')
  await new Promise((resolve) => vite.on('exit', resolve))
} catch (error) {
  stopVite()
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
