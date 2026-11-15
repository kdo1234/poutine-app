#!/usr/bin/env node
// Stands in for the esbuild binary under a gate's vitest runs (ESBUILD_BINARY_PATH): runs the real
// binary on the same stdio and appends one line to POUTINE_ESBUILD_EXIT_LOG when it ends, with its
// exit code and signal. vitest only reports "The service was stopped: write EPIPE" (FLAKE-J); this
// names how the service ended. gate-why prints the abnormal lines.
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { constants } from 'node:os'
import { appendLineSync } from '../../electron/atomicWrite.ts'
import { hostPlatform } from '../../electron/platform/host.ts'

const logFile = process.env.POUTINE_ESBUILD_EXIT_LOG
const note = (text) => {
  if (!logFile) return
  try { appendLineSync(logFile, `${new Date().toISOString()} esbuild wrapper pid=${process.pid} ${text}`) } catch {
    // best-effort: the diagnostic never breaks the run
  }
}

const real = process.env.POUTINE_ESBUILD_REAL
  ?? createRequire(import.meta.url).resolve(`@esbuild/${hostPlatform()}-${process.arch}/bin/esbuild`)
const child = spawn(real, process.argv.slice(2), { stdio: 'inherit' })
child.on('error', (error) => { note(`could not start ${real}: ${error.message}`); process.exit(127) })
child.on('exit', (code, signal) => {
  note(`child pid=${child.pid} exit code=${code ?? 'none'} signal=${signal ?? 'none'}`)
  process.exit(code ?? 128 + (constants.signals[signal] ?? 1))
})
