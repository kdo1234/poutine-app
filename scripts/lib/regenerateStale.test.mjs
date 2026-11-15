import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { generatedFixReport, generatorFor, manualFixes, runGeneratedFix } from './regenerateStale.mjs'
import { writeGeneratedFile } from './writeIfChanged.mjs'
import { generatedChecks } from '../check-generated-artifacts.mjs'
import packageJson from '../../package.json' with { type: 'json' }

const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

/** A temp tree whose artifacts `a`, `b`, `config` are fixed by `<name>:generate`, and a `run` that stands in for npm. */
function tempTree(stale) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'generated-fix-'))
  dirs.push(dir)
  const names = ['a', 'b', 'config']
  for (const name of names) fs.writeFileSync(path.join(dir, name), stale.includes(name) ? 'old' : `${name} v2`)
  const order = []
  const run = async ([command, args]) => {
    const script = args.at(-1)
    const name = script.replace(/:(check|generate)$/u, '')
    const file = path.join(dir, name)
    if (script.endsWith(':check')) return { ok: fs.readFileSync(file, 'utf8') === `${name} v2`, text: `${name} stale` }
    order.push(name)
    const lines = []
    const log = console.log
    console.log = (line) => lines.push(line)
    try {
      writeGeneratedFile(file, `${name} v2`, dir)
    } finally {
      console.log = log
    }
    return { ok: !fs.existsSync(path.join(dir, `${name}.broken`)), text: lines.join('\n') }
  }
  return { dir, run, order, scripts: Object.fromEntries(names.map((name) => [`${name}:generate`, 'x'])) }
}
const checksFor = (...names) => names.map((name) => ['npm', ['run', `${name}:check`]])

describe('generated:fix (RULE-2)', async () => {
  it('fixes two stale artifacts in one run, the config first, and reports what it wrote', async () => {
    const tree = tempTree(['a', 'config'])
    const result = await runGeneratedFix({ checks: checksFor('a', 'b', 'config'), scripts: tree.scripts, run: tree.run })
    expect(result.ok).toBe(true)
    expect(tree.order).toEqual(['config', 'a'])
    expect(result.fixed).toEqual([{ script: 'config:check', written: ['config'] }, { script: 'a:check', written: ['a'] }])
    expect(fs.readFileSync(path.join(tree.dir, 'a'), 'utf8')).toBe('a v2')
    expect(generatedFixReport(result)).toEqual(['regenerated config: config', 'regenerated a: a', 'stage the regenerated files'])
  })

  it('does nothing on a clean tree', async () => {
    const tree = tempTree([])
    const result = await runGeneratedFix({ checks: checksFor('a', 'b'), scripts: tree.scripts, run: tree.run })
    expect(tree.order).toEqual([])
    expect(generatedFixReport(result)).toEqual(['generated:fix: every generated artifact is up to date; nothing written'])
  })

  it('fails when a generator fails, still fixes the others, and fails on a check with no generator', async () => {
    const tree = tempTree(['a', 'b'])
    fs.writeFileSync(path.join(tree.dir, 'a.broken'), '')
    const result = await runGeneratedFix({ checks: [...checksFor('a', 'b'), ['npm', ['run', 'generated-headers:check']]], scripts: tree.scripts, run: async (command) => (command[1].at(-1) === 'generated-headers:check' ? { ok: false, text: '' } : tree.run(command)) })
    expect(result.ok).toBe(false)
    expect(result.fixed.map((entry) => entry.script)).toEqual(['b:check'])
    expect(result.failed.map((entry) => entry.script)).toEqual(['a:check', 'generated-headers:check'])
  })

  it('fails when a check still drifts after its generator ran', async () => {
    const result = await runGeneratedFix({ checks: checksFor('a'), scripts: { 'a:generate': 'x' }, run: async ([, args]) => ({ ok: args.at(-1) === 'a:generate', text: '' }) })
    expect(result.ok).toBe(false)
    expect(result.failed[0].reason).toContain('still out of date')
  })

  it('names a generator for every generated check of the repo except the hand-fixed one', () => {
    for (const [, args] of generatedChecks) {
      const script = args.at(-1)
      expect(generatorFor(script, packageJson.scripts) !== null || script in manualFixes, script).toBe(true)
    }
  })
})
