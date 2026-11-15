#!/usr/bin/env node
/**
 * Generates or checks python/learn/lab-spec-fixtures.generated.json (RULE-2: a generated
 * file has a header and a check). The fixture is the VizSpec dicts lab.py emits for one call
 * of each helper; python/learn/lab_spec_fixtures.py produces it.
 *
 *   node scripts/check-lab-spec-fixtures.mjs           # check (part of generated:check)
 *   node scripts/check-lab-spec-fixtures.mjs --write   # regenerate
 *
 * The check has two halves:
 * 1. Without Python: every committed spec must validate against src/learn/viz/spec.ts, so a
 *    spec.ts change that breaks lab.py's shapes fails here.
 * 2. With a Python that has numpy (LEARN_PYTHON, else `python3`, else `uv run --with numpy`):
 *    lab.py's output must equal the committed file. When none is available this half is
 *    skipped with a warning (the same rule as learn:pack:check's supportedApi.generated.json);
 *    test_lab.py runs the same comparison under pytest.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateVizSpec } from '../src/learn/viz/spec.ts'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fixturePath = path.join(repoRoot, 'python/learn/lab-spec-fixtures.generated.json')
const generatorPath = path.join(repoRoot, 'python/learn/lab_spec_fixtures.py')
const write = process.argv.includes('--write')
const relativeFixture = path.relative(repoRoot, fixturePath)

function pythonCandidates() {
  if (process.env.LEARN_PYTHON) return [[process.env.LEARN_PYTHON, []]]
  return [
    ['python3', []],
    ['uv', ['run', '--no-project', '--quiet', '--with', 'numpy', 'python']],
  ]
}

function hasNumpy(command, prefix) {
  const result = spawnSync(command, [...prefix, '-c', 'import numpy'], { encoding: 'utf8', timeout: 180_000 })
  return !result.error && result.status === 0
}

function findPython() {
  return pythonCandidates().find(([command, prefix]) => hasNumpy(command, prefix)) ?? null
}

function validateCommittedSpecs() {
  const specs = JSON.parse(fs.readFileSync(fixturePath, 'utf8'))
  if (!Array.isArray(specs)) throw new Error(`${relativeFixture} must be a JSON array of viz specs.`)
  const problems = specs.flatMap((spec, index) => validateVizSpec(spec).map((error) => `spec[${index}]: ${error}`))
  if (problems.length > 0) {
    console.error(`${relativeFixture} no longer validates against src/learn/viz/spec.ts:\n${problems.map((line) => `  - ${line}`).join('\n')}`)
    process.exit(1)
  }
}

const python = findPython()
if (write) {
  if (!python) {
    console.error('No Python with numpy found (set LEARN_PYTHON, or install python3 numpy or uv); cannot regenerate the lab spec fixtures.')
    process.exit(1)
  }
  const [command, prefix] = python
  const result = spawnSync(command, [...prefix, generatorPath], { stdio: 'inherit', cwd: repoRoot })
  if (result.status !== 0) process.exit(result.status ?? 1)
  validateCommittedSpecs()
} else {
  validateCommittedSpecs()
  if (!python) {
    console.warn(`[lab-spec-fixtures] warning: no Python with numpy (set LEARN_PYTHON) — ${relativeFixture} validated against spec.ts but not regenerated from lab.py.`)
  } else {
    const [command, prefix] = python
    const result = spawnSync(command, [...prefix, generatorPath, '--check'], { stdio: 'inherit', cwd: repoRoot })
    if (result.status !== 0) process.exit(result.status ?? 1)
  }
}
