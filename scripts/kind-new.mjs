#!/usr/bin/env node
/**
 * Add a kind: npm run kind:new -- kinds/<kind>.kind.toml
 * 1. checks the descriptor with the generator (it refuses an unknown key and prints every problem);
 * 2. writes the generated files (npm run config:generate);
 * 3. lists the hook modules the descriptor declares that do not exist yet (the compiler requires them);
 * 4. runs tsc, config:check, generated:check and rules:check.
 * A plain kind needs no code. `--skip-checks` stops after step 3.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'smol-toml'
import { writeFileAtomicSync } from '../electron/atomicWrite.ts'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function kindOf(tomlText) {
  const kind = parse(tomlText).kind
  if (typeof kind !== 'string' || !/^[a-z][a-z0-9]*$/u.test(kind)) throw new Error('The descriptor needs `kind = "<lowercase name>"`.')
  return kind
}

/** The files `[code]` names that do not exist: `code` is the descriptor's resolved `[code]` table. */
export function missingCodeFiles(code, exists) {
  const wanted = [...Object.values(code ?? {}).filter((value) => typeof value === 'string'), ...(Array.isArray(code?.modules) ? code.modules : [])]
  return wanted.filter((file) => !exists(file))
}

// The kind registry feeds the merge and index bundles, so they are rebuilt with the config.
export const generateCommands = [
  ['npm', ['run', 'config:generate']],
  ['npm', ['run', 'merge-bundle:generate']],
  ['npm', ['run', 'index-bundle:generate']],
]

export const checkCommands = [
  ['npx', ['tsc', '-b']],
  ['npm', ['run', 'config:check']],
  ['npm', ['run', 'generated:check']],
  ['npm', ['run', 'rules:check']],
]

function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== '--')
  const descriptorArg = args.find((arg) => !arg.startsWith('--'))
  if (!descriptorArg) { console.error('usage: npm run kind:new -- kinds/<kind>.kind.toml [--skip-checks]'); process.exit(64) }
  const source = path.resolve(repoRoot, descriptorArg)
  if (!fs.existsSync(source)) { console.error(`kind:new: descriptor not found: ${descriptorArg}`); process.exit(1) }
  const kind = kindOf(fs.readFileSync(source, 'utf8'))
  const target = path.join(repoRoot, 'kinds', `${kind}.kind.toml`)
  if (path.resolve(source) !== target) {
    if (fs.existsSync(target)) { console.error(`kind:new: kinds/${kind}.kind.toml exists; edit it in place and run again.`); process.exit(1) }
    writeFileAtomicSync(target, fs.readFileSync(source))
  }
  for (const [command, commandArgs] of generateCommands) {
    const generated = spawnSync(command, commandArgs, { cwd: repoRoot, stdio: 'inherit' })
    if (generated.status !== 0) process.exit(generated.status ?? 1)
  }
  const json = JSON.parse(fs.readFileSync(path.join(repoRoot, 'kinds/kinds.generated.json'), 'utf8'))
  const missing = missingCodeFiles(json.kinds[kind]?.kindPolicy?.code, (file) => fs.existsSync(path.join(repoRoot, file)))
  if (missing.length > 0) console.log(`\nkind:new: the compiler now requires these files:\n${missing.map((file) => `  ${file}`).join('\n')}\n`)
  if (args.includes('--skip-checks')) return
  for (const [command, commandArgs] of checkCommands) {
    const result = spawnSync(command, commandArgs, { cwd: repoRoot, stdio: 'inherit' })
    if (result.status !== 0) { console.error(`kind:new: ${command} ${commandArgs.join(' ')} failed${missing.length > 0 ? ' (the missing files above are the likely cause)' : ''}`); process.exit(result.status ?? 1) }
  }
}

if (import.meta.main) main()
