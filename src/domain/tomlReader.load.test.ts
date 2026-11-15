// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { cpuMillis } from '../test/cpuTime'
import { parseSpecToml } from './tomlReader'
import { unknownTomlSegments } from './objectYaml'
import { at } from '../test/at'

// N1 / C2 (cross-cutting-6, smol-toml advisory): a synced vault file is parsed on every platform,
// so a hostile shape must not stall the reader. 40k key lines (about 430 KB) is the shape the
// advisory work measured; the parse stays close to linear (budget kind, run serially).

function keyLines(count: number) {
  return `format = "poutine.task.v1"\nid = "task_dos"\nname = "Dos"\n${Array.from({ length: count }, (_, index) => `key_${index} = "value ${index}"`).join('\n')}\n`
}

function medianCpuMs(run: () => void) {
  const times: number[] = []
  for (let round = 0; round < 5; round += 1) {
    times.push(cpuMillis(run))
  }
  return at(times.sort((a, b) => a - b), 2)
}

describe('TOML reader under a hostile file (N1)', () => {
  it('reads 40k key lines in a second, close to linear in the key count', () => {
    const half = keyLines(20_000)
    const full = keyLines(40_000)
    expect(full.length).toBeGreaterThan(400_000)
    expect(Object.keys(parseSpecToml(full))).toHaveLength(40_003)
    const halfMs = medianCpuMs(() => { parseSpecToml(half); unknownTomlSegments('task', half) })
    const fullMs = medianCpuMs(() => { parseSpecToml(full); unknownTomlSegments('task', full) })
    expect(fullMs).toBeLessThan(1_000)
    // Twice the keys costs at most about three times as long (quadratic would be four).
    expect(fullMs / Math.max(halfMs, 1)).toBeLessThan(3)
  }, 60_000)

  it.each([
    ['40k nested arrays', `a = ${'['.repeat(40_000)}${']'.repeat(40_000)}\n`],
    ['40k nested inline tables', `a = ${'{ b = '.repeat(40_000)}1${' }'.repeat(40_000)}\n`],
    ['40k dotted key parts', `${Array.from({ length: 40_000 }, (_, index) => `k${index}`).join('.')} = 1\n`],
  ])('refuses or reads %s within the budget', (_name, text) => {
    const started = performance.now()
    try {
      parseSpecToml(text)
    } catch {
      // refused: fine, as long as it is quick
    }
    expect(performance.now() - started).toBeLessThan(1_000)
  }, 60_000)
})
