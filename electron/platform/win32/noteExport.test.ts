import { expect, it } from 'vitest'
import { windowsNoteExportAllowed } from './noteExport'

it('allows print, PDF and markdown and refuses share', () => {
  expect(['print', 'pdf', 'markdown'].map((action) => windowsNoteExportAllowed(action))).toEqual([true, true, true])
  expect(windowsNoteExportAllowed('share')).toBe(false)
})
