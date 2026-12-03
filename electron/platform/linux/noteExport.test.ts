import { expect, it } from 'vitest'
import { linuxNoteExportAllowed } from './noteExport'

it('allows print, PDF and markdown and refuses share', () => {
  expect(['print', 'pdf', 'markdown'].map((action) => linuxNoteExportAllowed(action))).toEqual([true, true, true])
  expect(linuxNoteExportAllowed('share')).toBe(false)
})
