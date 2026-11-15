import { describe, expect, it } from 'vitest'
import { cpuMillis } from '../test/cpuTime'
import { preserveMarkdownTables } from './markdownTables'

/** A ~5 MB note with 2,000 tables, each written in an aligned style the export does not keep. */
function hugeTableNote(cell: string) {
  const table = (index: number) => `| Name   | Value |\n| ------ | ----- |\n| row${String(index).padStart(4, '0')} | ${cell} |\n`
  const filler = 'Paragraph text between the tables. '.repeat(70)
  return Array.from({ length: 2_000 }, (_, index) => `${filler}\n\n${table(index)}`).join('\n')
}

describe('preserveMarkdownTables on a huge note (PF7, bench)', () => {
  it('restores 2,000 tables of a 5 MB note in under 50 ms (one pass, linear)', () => {
    const previous = hugeTableNote('1    ')
    const exported = previous.replace(/\| Name {3}\| Value \|/gu, '| Name | Value |')
    expect(previous.length).toBeGreaterThan(5_000_000)
    preserveMarkdownTables(exported, previous)
    let restored = ''
    const elapsed = cpuMillis(() => { restored = preserveMarkdownTables(exported, previous) })
    expect(restored).toBe(previous)
    expect(elapsed, `used ${elapsed.toFixed(1)} ms of CPU`).toBeLessThan(50)
  })
})
