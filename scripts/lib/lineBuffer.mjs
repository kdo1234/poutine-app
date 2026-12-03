// setvbuf(_IOLBF) for one piped child. The caller keeps that child in its process
// group; this module only builds the environment that preloads the library: on macOS
// a dylib it compiles, on Linux the one coreutils' stdbuf preloads.
import { execFileSync } from 'node:child_process'
import { hostPlatform } from '../../electron/platform/host.ts'
import { ccBin, envBin, stdbufBin } from './systemBins.mjs'
import { mkdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const sourcePath = fileURLToPath(new URL('./linebuf.c', import.meta.url))
let cachedPath = ''

export function lineBufferDylibPath() {
  if (cachedPath) return cachedPath
  // dyld ignores an inserted library that sits directly in the temp directory.
  const dir = join(tmpdir(), 'poutine-linebuf')
  const dylib = join(dir, `linebuf-${process.pid}-${randomBytes(4).toString('hex')}.dylib`)
  try {
    mkdirSync(dir, { recursive: true })
    execFileSync(ccBin, ['-dynamiclib', '-o', dylib, sourcePath], { stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    const stderr = error && error.stderr ? error.stderr.toString().trim() : ''
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`line buffer dylib failed to compile: ${message}${stderr ? `\n${stderr}` : ''}`)
  }
  cachedPath = dylib
  return dylib
}

let cachedStdbuf = null

/** What `stdbuf -oL -eL` adds to a child's environment, asked of this system's stdbuf (its library's
 *  place differs by distribution and by coreutils). Running stdbuf once keeps the child's own command line. */
function stdbufVariables() {
  if (cachedStdbuf) return cachedStdbuf
  const printed = execFileSync(stdbufBin, ['-oL', '-eL', envBin, '-0'], { encoding: 'utf8', env: {}, stdio: ['ignore', 'pipe', 'pipe'] })
  const entries = printed.split('\0').filter(Boolean).map((entry) => [entry.slice(0, entry.indexOf('=')), entry.slice(entry.indexOf('=') + 1)])
  const found = Object.fromEntries(entries.filter(([name]) => name === 'LD_PRELOAD' || name.startsWith('_STDBUF_')))
  if (!found.LD_PRELOAD) throw new Error('line buffering failed: stdbuf set no LD_PRELOAD')
  cachedStdbuf = found
  return found
}

/** Prepend the line-buffer library. An existing preload list stays after it. */
export function lineBufferedChildEnv(env) {
  // Windows has no preload: its child runs with the env it was given (PORT-1).
  if (hostPlatform() === 'linux') {
    const added = stdbufVariables()
    const library = added.LD_PRELOAD.replace(/^:+|:+$/gu, '')
    return { ...env, ...added, LD_PRELOAD: env.LD_PRELOAD ? `${library}:${env.LD_PRELOAD}` : library }
  }
  if (hostPlatform() !== 'darwin') return env
  const dylib = lineBufferDylibPath()
  const previous = env.DYLD_INSERT_LIBRARIES
  return { ...env, DYLD_INSERT_LIBRARIES: previous ? `${dylib}:${previous}` : dylib }
}

/** Env for one run-swift-tests child. Only `swift test` (including under env or lockf) is changed. */
export function childEnvForSwiftStep(command, args, env) {
  const parts = [command, ...args]
  if (!parts.includes('swift') || !parts.includes('test')) return env
  return lineBufferedChildEnv(env)
}
