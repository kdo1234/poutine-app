import { describe, expect, it } from 'vitest'
import fileNameVectors from '../../shared/contracts/source-file-names.json' with { type: 'json' }
import { formatSourceByteSize, sanitizeSourceFileName, sourceFileNameMaxBytes } from './sourceFiles'

// Shared with Swift SourceFileName.sanitized (PoutineCapture CaptureObjectFilesContractTests).
describe('shared source file name vectors', () => {
  for (const testCase of fileNameVectors.cases) {
    it(testCase.name, () => {
      expect(sanitizeSourceFileName(testCase.input) || 'file').toBe(testCase.expected)
    })
  }

  it('cuts a long name at the byte cap', () => {
    expect(new TextEncoder().encode(sanitizeSourceFileName(`${'a'.repeat(300)}.pdf`)).length).toBeLessThanOrEqual(sourceFileNameMaxBytes)
  })
})

describe('source byte size text', () => {
  it('formats sizes and leaves an empty size blank', () => {
    expect(formatSourceByteSize(512)).toBe('512 bytes')
    expect(formatSourceByteSize(2048)).toBe('2 KB')
    expect(formatSourceByteSize(5 * 1024 * 1024)).toBe('5.2 MB')
    expect(formatSourceByteSize(0)).toBe('')
  })
})
