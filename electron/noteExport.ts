import { join } from 'node:path'
import { noteExportFileName, type MacNoteExportKind } from '../src/domain/noteExportFile'
import { writeFileAtomic } from './atomicWrite'

/** A note body above this is refused. A plain-text note can be several megabytes; this stays above that. */
export const noteExportMaxChars = 20_000_000

/** A cancelled export is an outcome; a failure rejects (R14) with this text, never the cause's (it can name a path). */
export type NoteExportResult = { ok: true } | { ok: false; reason: 'cancelled' }

export const noteExportFailedText = 'The note could not be exported.'

export type NoteExportSender = {
  isDestroyed(): boolean
  print(options: { printBackground: boolean }, callback: (success: boolean, failureReason: string) => void): void
  printToPDF(options: { printBackground: boolean; pageSize: 'Letter' }): Promise<Uint8Array>
}

type NoteExportSaveDialog = {
  title: string
  defaultPath: string
  buttonLabel: string
  filters: { name: string; extensions: string[] }[]
}

export type NoteExportHost = {
  platform: string
  sender: NoteExportSender
  share: (texts: string[]) => void
  saveDialog: (options: NoteExportSaveDialog) => Promise<{ canceled: boolean; filePath?: string }>
  saveExport: (path: string, data: string | Buffer) => Promise<void>
  documentsPath: () => string
}

type NoteExportRequest = { action: MacNoteExportKind; text: string; fileName: string }

const exportKinds = new Set<string>(['share', 'print', 'pdf', 'markdown'])

/** The renderer names the action and the text. It does not name the path. */
function noteExportRequest(payload: unknown): NoteExportRequest | null {
  if (!payload || typeof payload !== 'object') return null
  const record = payload as { action?: unknown; text?: unknown; fileName?: unknown }
  if (typeof record.action !== 'string' || !exportKinds.has(record.action)) return null
  if (typeof record.text !== 'string' || record.text.length > noteExportMaxChars) return null
  if (typeof record.fileName !== 'string') return null
  return { action: record.action as MacNoteExportKind, text: record.text, fileName: record.fileName }
}

/** The file the save dialog picked, written by the atomic-write owner. */
export function writeNoteExportFile(path: string, data: string | Buffer): Promise<void> {
  return writeFileAtomic(path, data, { mode: 0o644 })
}

function printNote(sender: NoteExportSender): Promise<NoteExportResult> {
  if (sender.isDestroyed()) return Promise.reject(new Error(noteExportFailedText))
  return new Promise((resolve, reject) => {
    try {
      sender.print({ printBackground: true }, (success, failureReason) => {
        if (success) resolve({ ok: true })
        else if (/cancel/iu.test(failureReason ?? '')) resolve({ ok: false, reason: 'cancelled' })
        else reject(new Error(noteExportFailedText))
      })
    } catch {
      reject(new Error(noteExportFailedText))
    }
  })
}

async function pickedExportPath(host: NoteExportHost, options: NoteExportSaveDialog): Promise<string | null> {
  const picked = await host.saveDialog(options)
  if (picked.canceled || !picked.filePath) return null
  return picked.filePath
}

/**
 * Mac note export (NF13). Share uses the system share menu. Print and PDF print
 * the sender's page (the renderer has marked the rendered note). The markdown
 * file and the PDF are written only to the path the save dialog returns.
 */
export async function runNoteExport(payload: unknown, host: NoteExportHost): Promise<NoteExportResult> {
  if (host.platform !== 'darwin') throw new Error(noteExportFailedText)
  const request = noteExportRequest(payload)
  if (!request) throw new Error(noteExportFailedText)
  if (request.action === 'share') {
    host.share([request.text])
    return { ok: true }
  }
  if (request.action === 'print') return await printNote(host.sender)
  if (request.action === 'pdf') {
    const chosen = await pickedExportPath(host, {
      title: 'Save as PDF',
      defaultPath: join(host.documentsPath(), noteExportFileName(request.fileName, 'pdf')),
      buttonLabel: 'Save',
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    })
    if (!chosen) return { ok: false, reason: 'cancelled' }
    if (host.sender.isDestroyed()) throw new Error(noteExportFailedText)
    const bytes = await host.sender.printToPDF({ printBackground: true, pageSize: 'Letter' })
    await host.saveExport(chosen, Buffer.from(bytes))
    return { ok: true }
  }
  const chosen = await pickedExportPath(host, {
    title: 'Export as Markdown',
    defaultPath: join(host.documentsPath(), noteExportFileName(request.fileName, 'md')),
    buttonLabel: 'Export',
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  })
  if (!chosen) return { ok: false, reason: 'cancelled' }
  await host.saveExport(chosen, request.text)
  return { ok: true }
}

export type NoteExportIpc = {
  handle(
    channel: 'note:export',
    listener: (event: { sender: NoteExportSender }, payload: unknown) => Promise<NoteExportResult>,
  ): void
}

export function registerNoteExport(ipc: NoteExportIpc, deps: {
  platform: string
  share: (texts: string[]) => void
  saveDialog: NoteExportHost['saveDialog']
  saveExport: NoteExportHost['saveExport']
  documentsPath: () => string
  log?: (error: unknown) => void
}) {
  ipc.handle('note:export', async (event, payload) => {
    try {
      return await runNoteExport(payload, {
        platform: deps.platform,
        sender: event.sender,
        share: deps.share,
        saveDialog: deps.saveDialog,
        saveExport: deps.saveExport,
        documentsPath: deps.documentsPath,
      })
    } catch (error) {
      deps.log?.(error)
      throw new Error(noteExportFailedText, { cause: error })
    }
  })
}
