#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// Opt-in Olah smoke (npm run mirror:olah:smoke; never part of the gate). Olah
// (github.com/vtuber-plan/olah) is an open-source, self-hosted Hugging Face mirror that clients
// use through HF_ENDPOINT, like an Artifactory huggingfaceml remote. This script:
//   1. installs Olah into a venv under the OS temp dir (reused by later runs; skips with a clear
//      message when python3 or pip cannot install it),
//   2. starts it on a free loopback port with its cache in the same temp dir,
//   3. runs the Hugging Face mirror probe (electron/components/mirrorProbe.ts) against it for
//      every catalog Ollama model,
//   4. when an Ollama answers on 127.0.0.1:11434, installs the smallest mapped model
//      (nomic-embed-text, 274 MB) end to end through Olah with the component owner and asks
//      Ollama for one embedding. The model stays installed, as an app install would leave it.
// Olah itself downloads from huggingface.co, so this needs the internet.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onDeviceModelCatalog } from '../src/domain/onDeviceModels.ts'
import { formatProbeLine, probeMirror, probeSummary } from '../electron/components/mirrorProbe.ts'
import { importThroughOwner, localOllama, localOllamaVersion } from './lib/ollamaSmoke.mjs'
import { stopProcessGroup } from './lib/runWithTimeout.mjs'

const work = join(tmpdir(), 'poutine-olah-smoke')
const venv = join(work, 'venv')
const olahCli = join(venv, 'bin', 'olah-cli')
const smokeTag = 'nomic-embed-text'

function skip(reason) {
  console.log(`skip: ${reason}`)
  process.exit(0)
}

function installOlah() {
  if (existsSync(olahCli)) return
  console.log(`Installing Olah into ${venv} (once).`)
  try {
    execFileSync('python3', ['-m', 'venv', venv], { stdio: 'ignore' })
    execFileSync(join(venv, 'bin', 'pip'), ['install', '--quiet', 'olah'], { stdio: ['ignore', 'ignore', 'inherit'] })
  } catch (error) {
    skip(`Olah could not be installed (${error instanceof Error ? splitLines(error.message)[0] : String(error)}). It needs python3 with venv and pip access to PyPI.`)
  }
  if (!existsSync(olahCli)) skip(`pip installed Olah but ${olahCli} is missing.`)
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function waitForOlah(url, olah) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (olah.exitCode !== null) throw new Error(`Olah exited with code ${olah.exitCode}.`)
    try {
      await fetch(url, { signal: AbortSignal.timeout(1000) })
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
  throw new Error('Olah did not answer within 30 s.')
}

installOlah()
const port = await freePort()
const netloc = `127.0.0.1:${port}`
const mirror = `http://${netloc}`
const olah = spawn(olahCli, ['--host', '127.0.0.1', '--port', String(port), '--mirror-netloc', netloc, '--mirror-lfs-netloc', netloc, '--repos-path', join(work, 'repos')], { stdio: ['ignore', 'ignore', 'pipe'], detached: true })
let olahLog = ''
olah.stderr.on('data', (chunk) => { olahLog = `${olahLog}${chunk}`.slice(-4000) })
let failed = false
try {
  await waitForOlah(mirror, olah)
  console.log(`Olah answers on ${mirror}. Probing every catalog Ollama model through it.`)
  const lines = await probeMirror({ sources: { huggingface: mirror }, catalog: onDeviceModelCatalog(), fetchImpl: fetch, allowCacheFill: true, onLine: (line) => console.log(formatProbeLine(line)) })
  const summary = probeSummary(lines)
  console.log(`Summary: ${summary.text}.`)
  failed = !summary.passed
  const version = await localOllamaVersion()
  if (!version) {
    console.log(`skip install: no Ollama answers on ${localOllama}.`)
  } else {
    const mapping = onDeviceModelCatalog().find((entry) => entry.id === smokeTag)?.huggingFace
    if (!mapping) throw new Error(`The catalog has no Hugging Face import for ${smokeTag}.`)
    console.log(`Installing ${smokeTag} into Ollama ${version} through Olah.`)
    await importThroughOwner({ tag: smokeTag, huggingFaceUrl: mirror, mapping, print: console.log })
    const response = await fetch(`${localOllama}/api/embed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: smokeTag, input: 'poutine smoke' }) })
    // best-effort: an embed response that is not JSON has no body
    const body = await response.json().catch(() => ({}))
    const dimensions = Array.isArray(body.embeddings?.[0]) ? body.embeddings[0].length : 0
    if (!response.ok || dimensions === 0) throw new Error(`Ollama installed ${smokeTag} but /api/embed failed: ${body.error ?? `HTTP ${response.status}`}`)
    console.log(`OK   ${smokeTag} installed through Olah; /api/embed returned ${dimensions} dimensions.`)
  }
} catch (error) {
  failed = true
  console.log(`FAIL ${error instanceof Error ? error.message : String(error)}`)
  if (olahLog.trim()) console.log(`Olah's last output:\n${olahLog.trim()}`)
} finally {
  if (olah.pid) stopProcessGroup(olah.pid)
}
process.exitCode = failed ? 1 : 0
