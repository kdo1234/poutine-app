import { describe, expect, it } from 'vitest'
import { commandsByPid } from './processListing.mjs'

describe('commandsByPid', () => {
  it('maps each pid to the rest of its row', () => {
    const map = commandsByPid('  12 /bin/x --a\n7   node  y \n9\n  5   \nnot a row\n')
    expect([...map]).toEqual([[12, '/bin/x --a'], [7, 'node  y '], [5, '']])
  })

  it('reads a row with a long run of blanks', () => {
    expect(commandsByPid(`1${' '.repeat(100_000)}a\n`).get(1)).toBe('a')
  })
})
