import { describe, expect, it } from 'vitest'
import fieldWrites from '../../shared/contracts/merge/field-writes.json' with { type: 'json' }
import { writeVaultObjectField, type ObjectFieldWriteRequest } from './vaultFileMerge'

// The conflict inbox's field writes (shared/contracts/merge/field-writes.json) against the TS
// engine; the Swift MergeContractTests run the same file through the JavaScriptCore bridge.

type FieldWriteCase = {
  name: string
  path: string
  text: string[] | null
  field: string
  expected?: string | null
  value: string | null
  result: { status: 'written'; text: string[] } | { status: 'stale' | 'unwritable' }
}

const fileText = (lines: readonly string[]) => `${lines.join('\n')}\n`

describe('writeVaultObjectField (shared/contracts/merge/field-writes.json)', () => {
  for (const testCase of fieldWrites.cases as FieldWriteCase[]) {
    it(testCase.name, () => {
      const request: ObjectFieldWriteRequest = {
        path: testCase.path,
        text: testCase.text === null ? null : fileText(testCase.text),
        field: testCase.field,
        value: testCase.value,
        ...('expected' in testCase ? { expected: testCase.expected } : {}),
      }
      const result = writeVaultObjectField(request)
      expect(result.status).toBe(testCase.result.status)
      if (testCase.result.status === 'written' && result.status === 'written') expect(result.text).toBe(fileText(testCase.result.text))
    })
  }
})
