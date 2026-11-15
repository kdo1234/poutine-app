// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const quickEntryAdapterFiles = [
  'src/app/appCommandRunner.ts',
  'src/components/QuickEntryDialog.tsx',
  'electron/quickEntryClipboardCommand.ts',
]

// Persistence being source-agnostic is enforced by the type (`InboxImportInput` has no source
// field) and exercised by src/app/quickEntryActions.test.ts; only the layering rule is a source guard.
describe('quick entry source guardrails', () => {
  it('keeps source adapters out of note/task object creation', () => {
    for (const file of quickEntryAdapterFiles) {
      const source = readFileSync(file, 'utf8')
      expect(source, file).not.toMatch(/\bcreateNote\b/u)
      expect(source, file).not.toMatch(/\bcreateTask\b/u)
      expect(source, file).not.toMatch(/\binboxObjectsFromImport\b/u)
      expect(source, file).not.toMatch(/\bsaveManyObjectMutations\b/u)
    }
  })
})
