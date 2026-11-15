// setvbuf(_IOLBF) for one piped child. The caller keeps that child in its process
// group; this module only builds the dylib and the environment that inserts it.
import { execFileSync } from 'node:child_process'
import { ccBin, mkdirBin } from './systemBins.mjs'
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
    execFileSync(mkdirBin, ['-p', dir])
    execFileSync(ccBin, ['-dynamiclib', '-o', dylib, sourcePath], { stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    const stderr = error && error.stderr ? error.stderr.toString().trim() : ''
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`line buffer dylib failed to compile: ${message}${stderr ? `\n${stderr}` : ''}`)
  }
  cachedPath = dylib
  return dylib
}

/** Prepend the line-buffer dylib. An existing DYLD_INSERT_LIBRARIES list stays after it. */
export function lineBufferedChildEnv(env) {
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
