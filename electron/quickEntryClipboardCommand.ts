import { readIntakeBytes } from '../src/domain/fileIntake'
import { normalizeQuickEntryInput } from '../src/domain/quickEntryPlanning'
import type { PoutineAppCommand } from '../src/platform/appCommandTypes'

/** Electron 44's clipboard reads are promises (the W3C Clipboard API shape). */
export type QuickEntryClipboardReaders = {
  readText: () => Promise<string>
  readImageDataUrl: () => Promise<string | undefined>
}

/** The parts of Electron's `clipboard` the readers use. */
export type ElectronClipboardSource = {
  readText(): Promise<string>
  read(): Promise<Array<{ types: string[]; getType(type: string): Promise<unknown> }>>
}

/**
 * Readers over Electron's clipboard: the text, and the first image item as a PNG data URL
 * (`pngDataUrl` turns the image's bytes into one, or undefined when they are no image). The image
 * goes through the intake owner first (R18), so one over the per-file cap is never read and
 * rejects with the refusal the user reads (Send to Inbox and Quick Entry show it).
 */
export function electronClipboardReaders(
  clipboard: ElectronClipboardSource,
  pngDataUrl: (bytes: Buffer) => string | undefined,
): QuickEntryClipboardReaders {
  return {
    readText: () => clipboard.readText(),
    readImageDataUrl: async () => {
      for (const item of await clipboard.read()) {
        const type = item.types.find((candidate) => candidate.startsWith('image/'))
        if (!type) continue
        const blob = await item.getType(type)
        if (!(blob instanceof Blob)) continue
        // `image.png`: the name a clipboard gives every image (Chromium's), as the owner expects.
        const read = await readIntakeBytes({ name: 'image.png', size: blob.size, slice: blob.slice.bind(blob), arrayBuffer: () => blob.arrayBuffer() }, 'quickEntry')
        if (!read.ok) throw new Error(read.message)
        return pngDataUrl(Buffer.from(read.bytes))
      }
      return undefined
    },
  }
}

function commandWithNormalized(
  extra: Omit<PoutineAppCommand, 'id'>,
  normalized: ReturnType<typeof normalizeQuickEntryInput>,
): Omit<PoutineAppCommand, 'id'> {
  return {
    ...extra,
    text: normalized.text,
    imageDataUrl: normalized.imageDataUrl,
    ...(normalized.projectId ? { projectId: normalized.projectId } : {}),
    suggestedKind: normalized.suggestedKind,
    source: normalized.source,
  }
}

export async function quickEntryCommandFromClipboardReaders(
  readers: QuickEntryClipboardReaders,
  extra: Omit<PoutineAppCommand, 'id'> = {},
): Promise<Omit<PoutineAppCommand, 'id'>> {
  if (extra.text !== undefined || extra.imageDataUrl !== undefined || extra.url !== undefined || extra.html !== undefined) {
    const normalized = normalizeQuickEntryInput({
      text: extra.text,
      html: extra.html,
      url: extra.url,
      imageDataUrl: extra.imageDataUrl,
      requestedKind: extra.suggestedKind,
      projectId: extra.projectId,
      source: extra.source ?? 'mac-clipboard',
    })
    return commandWithNormalized(extra, normalized)
  }
  const text = (await readers.readText()).trim()
  const imageDataUrl = await readers.readImageDataUrl()
  if (!text && !imageDataUrl) return extra
  const normalized = normalizeQuickEntryInput({
    text,
    imageDataUrl,
    projectId: extra.projectId,
    source: extra.source ?? 'mac-clipboard',
  })
  return commandWithNormalized(extra, normalized)
}
