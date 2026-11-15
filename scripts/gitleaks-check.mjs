#!/usr/bin/env node
// Secret scan (`npm run security:secrets:check`, commit gate step `secrets`): gitleaks' default
// rules with the allowlists in .gitleaks.toml. It fails on any finding; gitleaks prints each one
// with the secret redacted.
//
//   node scripts/gitleaks-check.mjs                  every commit in the git history (full gate, CI)
//   node scripts/gitleaks-check.mjs --files <path>...  only these files as they are on disk (the commit gate)
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const common = ['--config', '.gitleaks.toml', '--no-banner', '--redact', '--verbose', '--exit-code', '1', '--log-level', 'warn']

/** gitleaks' arguments: the whole history (`file` null) or one file. */
export function gitleaksArgs(file = null) {
  return file === null ? ['git', ...common, '.'] : ['dir', ...common, file]
}

function runGitleaks(args) {
  const result = spawnSync('gitleaks', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
  if (result.error) throw new Error(`gitleaks did not start: ${result.error.message} (brew install gitleaks)`)
  if (result.status !== 0 && result.status !== 1) throw new Error(`gitleaks exited ${result.status}\n${result.stderr}`)
  return { leaked: result.status === 1, output: `${result.stdout}${result.stderr}`.trim() }
}

function main(argv) {
  const filesAt = argv.indexOf('--files')
  if (filesAt < 0) {
    const { leaked, output } = runGitleaks(gitleaksArgs())
    if (leaked) console.error(output)
    console.log(`gitleaks: git history, ${leaked ? 'leaks found' : 'no leaks'}.`)
    return leaked ? 1 : 0
  }
  const files = argv.slice(filesAt + 1).filter((file) => existsSync(file))
  const leaking = []
  for (const file of files) {
    const { leaked, output } = runGitleaks(gitleaksArgs(file))
    if (!leaked) continue
    leaking.push(file)
    console.error(output)
  }
  console.log(`gitleaks: ${files.length} files, ${leaking.length} with leaks${leaking.length ? `: ${leaking.join(', ')}` : ''}.`)
  return leaking.length ? 1 : 0
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2))
