import { describe, expect, it, vi } from 'vitest'
import { inspectIntakeBytes, inspectIntakeFile, intakeFileList, intakeFileName, readIntakeBytes } from './fileIntake'
import { maxSourceBytes } from './limits'

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const at = new Date(2026, 9, 22, 20, 41, 7)

describe('intakeFileList', () => {
  it('keeps picker and drop order and treats a missing list as none', () => {
    const files = [new File(['a'], 'a.txt'), new File(['b'], 'b.txt')]
    expect(intakeFileList(files).map((file) => file.name)).toEqual(['a.txt', 'b.txt'])
    expect(intakeFileList(null)).toEqual([])
  })
})

describe('inspectIntakeFile', () => {
  it('refuses a file over the cap from its size alone, before reading a byte (F3)', async () => {
    const slice = vi.fn()
    const result = await inspectIntakeFile({ name: 'huge.png', size: maxSourceBytes + 1, slice }, 'chat')
    expect(result).toMatchObject({ ok: false, reason: 'too-large', message: '“huge.png” is 50 MB; files over 50 MB can\'t be attached.' })
    expect(slice).not.toHaveBeenCalled()
  })

  it('reads only the leading bytes of a file that fits', async () => {
    const file = new File([png, new Uint8Array(4096)], 'shot.png', { type: '' })
    const slice = vi.spyOn(file, 'slice')
    await expect(inspectIntakeFile(file, 'chat')).resolves.toMatchObject({ ok: true, mediaType: { mime: 'image/png' } })
    expect(slice).toHaveBeenCalledWith(0, 512)
  })

  it('accepts a .md with an empty type as markdown (F2)', async () => {
    const result = await inspectIntakeFile(new File(['# Notes\n'], 'notes.md', { type: '' }), 'chat')
    expect(result).toMatchObject({ ok: true, name: 'notes.md', mediaType: { mime: 'text/markdown', kind: 'text' } })
  })

  it('gives two clipboard images distinct generated ids and timestamped names (F1)', async () => {
    const first = await inspectIntakeFile(new File([png], 'image.png'), 'chat', at)
    const second = await inspectIntakeFile(new File([png], 'image.png'), 'chat', at)
    expect(first).toMatchObject({ ok: true, name: 'Screenshot 2026-10-22 at 20.41.07.png' })
    expect(first.ok && second.ok && first.id !== second.id).toBe(true)
    expect(first.ok && first.id).toMatch(/^source_[a-z0-9]{8}$/u)
  })

  it.each([
    ['deck.pptx', new Uint8Array([0x50, 0x4b, 0x03, 0x04]), 'unsupported', /chat can't read PPTX files yet/u],
    ['Budget.doc', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), 'old-office', /Save it as \.docx/u],
  ])('refuses %s for chat with a reason a person can read', async (name, bytes, reason, message) => {
    const result = await inspectIntakeFile(new File([bytes], name), 'chat')
    expect(result.ok ? null : result.reason).toBe(reason)
    expect(result.ok ? '' : result.message).toMatch(message)
  })

  it.each([
    ['photo.png', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), 'image/jpeg'],
    ['report.pdf', new TextEncoder().encode('not a pdf'), 'text/plain'],
    ['scan.png', new Uint8Array([0x00, 0x01, 0x02, 0xff]), 'image/png'],
  ])('keeps %s for chat, typed by the bytes it holds when they are recognised, else by its name', async (name, bytes, mime) => {
    await expect(inspectIntakeFile(new File([bytes], name), 'chat')).resolves.toMatchObject({ ok: true, name, mediaType: { mime } })
  })

  it('takes any sniffed type for a purpose that keeps files opaque', async () => {
    await expect(inspectIntakeFile(new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], 'deck.pptx'), 'source')).resolves.toMatchObject({ ok: true })
  })

  it('refuses an oversize file and an old Office file as a source without saying it was attached', async () => {
    const huge = await inspectIntakeFile({ name: 'huge.png', size: maxSourceBytes + 1, slice: vi.fn() }, 'source')
    expect(huge).toMatchObject({ ok: false, reason: 'too-large', message: '“huge.png” is 50 MB; files over 50 MB can\'t be saved as a source.' })
    const legacy = await inspectIntakeFile(new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])], 'Budget.doc'), 'source')
    expect(legacy.ok ? '' : legacy.message).toBe('“Budget.doc” is an old Office format. Save it as .docx and add it again.')
    expect(legacy.ok ? '' : legacy.message).not.toMatch(/attach/iu)
  })

  it.each(['note', 'source'] as const)('keeps a file whose bytes contradict its name for %s, typed by its name', async (purpose) => {
    const keynote = await inspectIntakeFile(new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], 'Talk.key'), purpose)
    expect(keynote).toMatchObject({ ok: true, name: 'Talk.key' })
    const legacy = await inspectIntakeFile(new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])], 'Budget.xls'), purpose)
    expect(legacy).toMatchObject({ ok: false, reason: 'old-office' })
  })
})

describe('readIntakeBytes', () => {
  it('never reads a refused file whole (F3)', async () => {
    const arrayBuffer = vi.fn()
    const result = await readIntakeBytes({ name: 'huge.zip', size: maxSourceBytes + 1, slice: vi.fn(), arrayBuffer }, 'source')
    expect(result).toMatchObject({ ok: false, reason: 'too-large' })
    expect(arrayBuffer).not.toHaveBeenCalled()
  })

  it('reads a file that fits and types it from its bytes, not its label', async () => {
    const result = await readIntakeBytes(new File([png], 'shot.bin', { type: 'application/pdf' }), 'note')
    expect(result).toMatchObject({ ok: true, mediaType: { mime: 'image/png' } })
    expect(result.ok && result.bytes).toEqual(png)
  })

  it('says a file that fails to read could not be read', async () => {
    const result = await readIntakeBytes({ name: 'gone.txt', size: 4, slice: () => new Blob(['text']), arrayBuffer: () => Promise.reject(new Error('NotReadableError')) }, 'note')
    expect(result).toMatchObject({ ok: false, reason: 'unreadable', message: '“gone.txt” couldn\'t be read.' })
  })
})

describe('inspectIntakeBytes', () => {
  it('checks bytes already read by their length, then their type', async () => {
    await expect(inspectIntakeBytes('shot.png', png, 'source')).resolves.toMatchObject({ ok: true, byteSize: png.byteLength, mediaType: { mime: 'image/png' } })
    await expect(inspectIntakeBytes('Old.ppt', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), 'source')).resolves.toMatchObject({ ok: false, reason: 'old-office' })
  })
})

describe('intakeFileName', () => {
  it('keeps a real name and renames only a clipboard image', () => {
    const image = { extension: 'jpg', mime: 'image/jpeg', kind: 'image' as const }
    expect(intakeFileName('Holiday.jpg', image, at)).toBe('Holiday.jpg')
    expect(intakeFileName('image.jpeg', image, at)).toBe('Screenshot 2026-10-22 at 20.41.07.jpg')
    expect(intakeFileName('', { extension: 'txt', mime: 'text/plain', kind: 'text' }, at)).toBe('Pasted file 2026-10-22 at 20.41.07.txt')
  })
})

