import { describe, expect, it } from 'vitest'
import type { ErrorCode } from './errorCodes'
import { httpErrorText } from './http'
import { ipcErrorText } from './ipc'
import { modelErrorText } from './model'
import { syncErrorText } from './sync'
import { vaultErrorText } from './vault'

const tables = [httpErrorText, ipcErrorText, modelErrorText, syncErrorText, vaultErrorText] as const

type TableKey =
  | keyof typeof httpErrorText
  | keyof typeof ipcErrorText
  | keyof typeof modelErrorText
  | keyof typeof syncErrorText
  | keyof typeof vaultErrorText

type Missing = Exclude<ErrorCode, TableKey>
type Extra = Exclude<TableKey, ErrorCode>

/** A code with no sentence, or a sentence for a code that is not in the union, fails the build. */
const everyCodeHasText: [Missing] extends [never] ? true : Missing = true
const everySentenceIsACode: [Extra] extends [never] ? true : Extra = true

describe('error text tables (HUB1)', () => {
  it('gives every code one non-empty sentence and no code two tables', () => {
    expect(everyCodeHasText).toBe(true)
    expect(everySentenceIsACode).toBe(true)
    const keys = tables.flatMap((table) => Object.keys(table))
    expect(new Set(keys).size).toBe(keys.length)
    for (const table of tables) {
      for (const text of Object.values(table)) expect(text.trim().length).toBeGreaterThan(0)
    }
  })
})
