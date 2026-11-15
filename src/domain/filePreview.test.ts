import { describe, expect, it } from 'vitest'
import { filePreviewBlob, hasPdfHeader } from './filePreview'

const bytes = (text: string) => new TextEncoder().encode(text)

describe('filePreviewBlob', () => {
  it('accepts the %PDF- header at the start or within the first 1024 bytes only', () => {
    expect(hasPdfHeader(bytes('%PDF-1.4'))).toBe(true)
    expect(hasPdfHeader(bytes(`${' '.repeat(500)}%PDF-1.4`))).toBe(true)
    expect(hasPdfHeader(bytes(`${' '.repeat(1100)}%PDF-1.4`))).toBe(false)
    expect(hasPdfHeader(bytes('<html>'))).toBe(false)
    expect(hasPdfHeader(new Uint8Array())).toBe(false)
  })

  it('types PDFs as application/pdf and images only from the allowlist', () => {
    expect(filePreviewBlob(bytes('%PDF-1.4'), 'pdf', 'text/html')?.type).toBe('application/pdf')
    expect(filePreviewBlob(bytes('<html>'), 'pdf', 'application/pdf')).toBeNull()
    expect(filePreviewBlob(bytes('x'), 'image', 'image/png')?.type).toBe('image/png')
    expect(filePreviewBlob(bytes('x'), 'image', 'image/x-evil')?.type).toBe('')
  })
})
