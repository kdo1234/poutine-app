import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  noteExportFailedText,
  noteExportMaxChars,
  registerNoteExport,
  runNoteExport,
  writeNoteExportFile,
  type NoteExportHost,
  type NoteExportSender,
} from './noteExport'
import { at } from '../src/test/at';

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempDir() {
  const root = mkdtempSync(join(tmpdir(), 'poutine-note-export-'))
  roots.push(root)
  return root
}

function sender(partial: Partial<NoteExportSender> = {}): NoteExportSender {
  return {
    isDestroyed: () => false,
    print: (_options, callback) => callback(true, ''),
    printToPDF: async () => Buffer.from('%PDF-note'),
    ...partial,
  }
}

function host(partial: Partial<NoteExportHost> = {}): NoteExportHost {
  return {
    platform: 'darwin',
    sender: sender(),
    share: () => undefined,
    saveDialog: async () => ({ canceled: true, filePath: '' }),
    saveExport: async () => undefined,
    documentsPath: () => '/docs',
    ...partial,
  }
}

describe('note export (NF13)', () => {
  it('shares the text and ignores a renderer path', async () => {
    const share = vi.fn()
    const writeFile = vi.fn()
    const result = await runNoteExport(
      { action: 'share', text: 'Hello', fileName: 'Note', filePath: '/etc/passwd' },
      host({ share, saveExport: writeFile }),
    )
    expect(result).toEqual({ ok: true })
    expect(share).toHaveBeenCalledWith(['Hello'])
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('prints the sender page and treats a cancelled print as not a failure', async () => {
    const print = vi.fn((_options: { printBackground: boolean }, callback: (success: boolean, failureReason: string) => void) => {
      callback(false, 'Print job canceled')
    })
    const cancelled = await runNoteExport(
      { action: 'print', text: 'Hello', fileName: 'Note' },
      host({ sender: sender({ print }) }),
    )
    expect(cancelled).toEqual({ ok: false, reason: 'cancelled' })
    expect(print).toHaveBeenCalledWith({ printBackground: true }, expect.any(Function))

    const ok = vi.fn((_options: { printBackground: boolean }, callback: (success: boolean, failureReason: string) => void) => {
      callback(true, '')
    })
    expect(await runNoteExport(
      { action: 'print', text: 'Hello', fileName: 'Note' },
      host({ sender: sender({ print: ok }) }),
    )).toEqual({ ok: true })
  })

  it('writes the PDF bytes only to the dialog path, after the user confirms', async () => {
    const writeFile = vi.fn(async (_file: string, _data: string | Buffer) => undefined)
    let snapshotted = false
    const printToPDF = vi.fn(async () => {
      snapshotted = true
      return Buffer.from('%PDF-note')
    })
    const saveDialog = vi.fn(async () => {
      expect(snapshotted).toBe(false)
      return { canceled: false, filePath: '/docs/chosen.pdf' }
    })
    const result = await runNoteExport(
      { action: 'pdf', text: 'Hello', fileName: 'Q3/Plan', filePath: '/etc/passwd' },
      host({ saveExport: writeFile, saveDialog, sender: sender({ printToPDF }) }),
    )
    expect(result).toEqual({ ok: true })
    expect(saveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: join('/docs', 'Q3 Plan.pdf') }))
    expect(writeFile).toHaveBeenCalledTimes(1)
    expect(at(writeFile.mock.calls, 0)[0]).toBe('/docs/chosen.pdf')
    expect(Buffer.from(at(writeFile.mock.calls, 0)[1]).toString()).toBe('%PDF-note')
  })

  it('does not snapshot or write when Save as PDF is cancelled', async () => {
    const writeFile = vi.fn()
    const printToPDF = vi.fn()
    const result = await runNoteExport(
      { action: 'pdf', text: 'Hello', fileName: 'Note' },
      host({ saveExport: writeFile, sender: sender({ printToPDF }), saveDialog: async () => ({ canceled: true }) }),
    )
    expect(result).toEqual({ ok: false, reason: 'cancelled' })
    expect(printToPDF).not.toHaveBeenCalled()
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('writes the markdown to the dialog path and not a renderer path', async () => {
    const writeFile = vi.fn(async (_file: string, _data: string | Buffer) => undefined)
    const result = await runNoteExport(
      { action: 'markdown', text: '# Hi\n', fileName: 'Note', filePath: '/etc/passwd' },
      host({
        saveExport: writeFile,
        saveDialog: async () => ({ canceled: false, filePath: '/docs/chosen.md' }),
      }),
    )
    expect(result).toEqual({ ok: true })
    expect(writeFile).toHaveBeenCalledWith('/docs/chosen.md', '# Hi\n')
  })

  it('writes through the atomic owner and refuses a symlink', async () => {
    const root = tempDir()
    const dest = join(root, 'Note.md')
    await writeNoteExportFile(dest, '# Hi\n')
    expect(readFileSync(dest, 'utf8')).toBe('# Hi\n')
    const real = join(root, 'real')
    mkdirSync(real)
    const link = join(root, 'link')
    symlinkSync(real, link)
    await expect(writeNoteExportFile(join(link, 'Note.md'), 'nope')).rejects.toThrow(/symbolic link/i)
    expect(existsSync(join(real, 'Note.md'))).toBe(false)
  })

  it('prints, saves a PDF and writes Markdown on Windows, and leaves share off', async () => {
    const share = vi.fn()
    const print = vi.fn((_options: { printBackground: boolean }, callback: (success: boolean, failureReason: string) => void) => {
      callback(true, '')
    })
    const writeFile = vi.fn(async (_file: string, _data: string | Buffer) => undefined)
    const printToPDF = vi.fn(async () => Buffer.from('%PDF-note'))
    const saveDialog = vi.fn(async () => ({ canceled: false, filePath: '/docs/chosen.bin' }))
    const windows = host({ platform: 'win32', share, saveExport: writeFile, saveDialog, sender: sender({ print, printToPDF }) })
    expect(await runNoteExport({ action: 'print', text: 'Hello', fileName: 'Note' }, windows)).toEqual({ ok: true })
    expect(print).toHaveBeenCalledWith({ printBackground: true }, expect.any(Function))
    expect(await runNoteExport({ action: 'pdf', text: 'Hello', fileName: 'Note' }, windows)).toEqual({ ok: true })
    expect(printToPDF).toHaveBeenCalledWith({ printBackground: true, pageSize: 'Letter' })
    expect(await runNoteExport({ action: 'markdown', text: '# Hi\n', fileName: 'Note' }, windows)).toEqual({ ok: true })
    expect(writeFile).toHaveBeenCalledWith('/docs/chosen.bin', '# Hi\n')
    await expect(runNoteExport({ action: 'share', text: 'Hello', fileName: 'Note' }, windows)).rejects.toThrow(noteExportFailedText)
    expect(share).not.toHaveBeenCalled()
  })

  it('does nothing off the Mac, and refuses a bad or huge payload', async () => {
    const share = vi.fn()
    const writeFile = vi.fn()
    await expect(runNoteExport(
      { action: 'share', text: 'Hello', fileName: 'Note' },
      host({ platform: 'linux', share, saveExport: writeFile }),
    )).rejects.toThrow(noteExportFailedText)
    await expect(runNoteExport({ action: 'nope', text: 'Hello', fileName: 'Note' }, host({ saveExport: writeFile }))).rejects.toThrow(noteExportFailedText)
    await expect(runNoteExport(
      { action: 'markdown', text: 'x'.repeat(noteExportMaxChars + 1), fileName: 'Note' },
      host({ saveExport: writeFile, saveDialog: async () => ({ canceled: false, filePath: '/docs/chosen.md' }) }),
    )).rejects.toThrow(noteExportFailedText)
    expect(share).not.toHaveBeenCalled()
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('rejects a failed write without the error text', async () => {
    let handler: ((event: { sender: NoteExportSender }, payload: unknown) => Promise<{ ok: boolean; reason?: string }>) | null = null
    registerNoteExport({
      handle: (channel, listener) => {
        expect(channel).toBe('note:export')
        handler = listener
      },
    }, {
      platform: 'darwin',
      share: () => undefined,
      saveDialog: async () => ({ canceled: false, filePath: '/docs/chosen.md' }),
      saveExport: async () => { throw new Error('secret path /etc/passwd') },
      documentsPath: () => '/docs',
    })
    const failure = await handler!({ sender: sender() }, { action: 'markdown', text: 'Hi', fileName: 'Note' }).catch((error: unknown) => error)
    expect(failure).toEqual(new Error(noteExportFailedText))
    expect((failure as Error).message).not.toContain('passwd')
  })
})
