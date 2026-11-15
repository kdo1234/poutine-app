#!/usr/bin/env node
import { splitLines } from '../lib/splitLines.mjs'
// The plan's promise: a field added only in kinds/task.kind.toml shows, saves and merges.
//   node scripts/dev/one-file-field-proof.mjs                   the proof
//   node scripts/dev/one-file-field-proof.mjs --fault hidden    planted: expects "shows" to fail
//   node scripts/dev/one-file-field-proof.mjs --fault machine   planted: expects "saves" to fail
//   node scripts/dev/one-file-field-proof.mjs --fault latest    planted: expects "merges" to fail
// Always restores the tree. Never commits. Exit 0 only when the expected outcome happened.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const tomlPath = 'kinds/task.kind.toml'
const snapshotPath = 'shared/contracts/merge/policy-snapshot.json'
const faults = {
  hidden: { line: 'panelHidden = true', failing: 'shows in the task panel' },
  machine: { line: 'writer = "machine"', failing: 'saves to the file and reads back' },
  latest: { line: 'merge = "latest"', failing: 'merges by the same rule as a plain text field' },
}

/** What a field's author types: nothing else. */
export function fieldText(extraLine = '') {
  return ['', '[[fields]]', 'key = "proofNote"', 'type = "text"', 'label = "Proof note"', 'order = 61', 'optional = true', ...(extraLine ? [extraLine] : []), ''].join('\n')
}

/** The descriptor with the field added: its entry, and its place in the read model's column order (same file). */
export function withProofField(text, extraLine = '') {
  const order = text.replace(/^(columnOrder = \[.*)\]$/mu, '$1, "proofNote"]')
  if (order === text) throw new Error('columnOrder not found in kinds/task.kind.toml')
  return order + fieldText(extraLine)
}

/** The paths adding a field may change: the one TOML, plus what generators write. */
export function allowedPath(path) {
  return path === tomlPath || /\.generated\./u.test(path) || path === snapshotPath || path === 'docs/user-guide.md'
}

function run(command, args, env = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', env: { ...process.env, ...env } })
  return { ok: result.status === 0, output: `${result.stdout}${result.stderr}` }
}
function must(command, args, env) {
  const result = run(command, args, env)
  if (!result.ok) throw new Error(`${[command, ...args].join(' ')} failed:\n${splitLines(result.output).filter((line) => /FAIL|error|Error|×/u.test(line)).slice(0, 30).join('\n') || splitLines(result.output).slice(-12).join('\n')}`)
}
// The proof's own two files may be uncommitted while it runs; nothing else may be.
const ownFiles = ['scripts/dev/one-file-field-proof.mjs', 'src/app/oneFileFieldProof.test.tsx']
const changed = () => splitLines(run('git', ['status', '--porcelain', '--untracked-files=all']).output).filter(Boolean).map((line) => line.slice(3)).filter((path) => !ownFiles.includes(path))
const regenerate = () => {
  must('npm', ['run', 'config:generate'])
  must('npm', ['run', 'rules:generate'])
  must('npm', ['run', 'merge-bundle:generate'])
  must('npm', ['run', 'index-bundle:generate'])
  must('npm', ['run', 'quick-add-bundle:generate'])
  must('npm', ['run', 'vault-doc:generate'])
}

if (import.meta.main) {
  const faultName = process.argv.includes('--fault') ? process.argv[process.argv.indexOf('--fault') + 1] : ''
  const fault = faults[faultName]
  if (faultName && !fault) throw new Error(`--fault must be one of ${Object.keys(faults).join(', ')}`)
  if (changed().length) throw new Error('The tree must be clean.')
  const original = readFileSync(tomlPath, 'utf8')
  const originalSnapshot = readFileSync(snapshotPath, 'utf8')
  let exit = 1
  try {
    writeFileSync(tomlPath, withProofField(original, fault?.line))
    regenerate()
    must('npx', ['vitest', 'run', 'src/domain/mergeProof.test.ts'], { MERGE_PROOF_UPDATE: '1' })
    const stray = changed().filter((path) => !allowedPath(path))
    if (stray.length) throw new Error(`Adding a field changed hand-written files:\n${stray.join('\n')}`)
    console.log(`changed: ${changed().join(' ')}`)
    must('npx', ['tsc', '-b'])
    must('npm', ['run', 'generated:check'])
    const tests = run('npx', ['vitest', 'run', 'src/app/oneFileFieldProof.test.tsx', '--reporter=verbose'], { POUTINE_FIELD_PROOF: '1' })
    if (fault) {
      const named = splitLines(tests.output).some((line) => /[×✗]|FAIL/u.test(line) && line.includes(fault.failing))
      if (tests.ok || !named) throw new Error(`Fault ${faultName}: expected "${fault.failing}" to fail.\n${tests.output.slice(-2000)}`)
      console.log(`fault ${faultName}: "${fault.failing}" failed, as it should`)
    } else {
      if (!tests.ok) throw new Error(splitLines(tests.output).filter((line) => /FAIL|×/u.test(line)).join('\n'))
      console.log('proof: the field shows, saves and merges')
    }
    exit = 0
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
  } finally {
    writeFileSync(tomlPath, original)
    writeFileSync(snapshotPath, originalSnapshot)
    regenerate()
    const left = changed()
    if (left.length) {
      console.error(`Not restored: ${left.join(' ')}`)
      exit = 1
    }
  }
  process.exit(exit)
}
