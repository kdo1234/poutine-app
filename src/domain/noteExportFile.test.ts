import { describe, expect, it } from 'vitest'
import { noteExportBaseName, noteExportFileName } from './noteExportFile'

describe('note export file name', () => {
  it('turns slashes into spaces and keeps one extension', () => {
    expect(noteExportBaseName('Q3/Plan')).toBe('Q3 Plan')
    expect(noteExportFileName('Q3/Plan', 'md')).toBe('Q3 Plan.md')
    expect(noteExportFileName('../../etc/passwd', 'pdf')).toBe('.. .. etc passwd.pdf')
    expect(noteExportFileName('Note.md', 'md')).toBe('Note.md')
    expect(noteExportFileName('..', 'md')).toBe('Note.md')
    expect(noteExportFileName('   ', 'pdf')).toBe('Note.pdf')
  })
})
