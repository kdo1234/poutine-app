import { useEffect, useState, type ClipboardEvent, type DragEvent, type HTMLAttributes, type ReactNode } from 'react'
import { useAui } from '@assistant-ui/react'
import { FileText, X } from 'lucide-react'
import { TextButton } from './TextButton'
import { dragCarriesFiles, longPasteFile, longPasteOffer, textWithoutPaste, type LongPasteOffer } from '../app/chatAttachControls'
import { imageInputNote, modelImageInput } from '../services/modelImageInput'
import type { ModelConfig } from '../domain/types'

/**
 * The composer's capability note (slice B `capabilities.input`, D11): when an image is attached
 * and the chat's model can't see images, it says the model gets the text Apple Vision reads
 * from the image instead. '' when no image is attached or the model sees images.
 */
export function useImageInputNote(model: Pick<ModelConfig, 'provider' | 'model' | 'baseUrl'> | undefined): string {
  const [note, setNote] = useState('')
  const provider = model?.provider
  const name = model?.model
  const baseUrl = model?.baseUrl
  useEffect(() => {
    if (!provider || !name) {
      setNote('')
      return undefined
    }
    let cancelled = false
    void (async () => {
      let next = ''
      try {
        next = imageInputNote(name, await modelImageInput({ provider, model: name, baseUrl }))
      } catch {
        // best-effort: the note is a hint: an unanswered capability shows none.
      }
      if (!cancelled) setNote(next)
    })()
    return () => { cancelled = true }
  }, [baseUrl, name, provider])
  return note
}

/**
 * The long-paste offer (design D9): a paste over `longPasteOfferChars` stays in the field and a
 * chip offers it as a text file instead. `onPaste` goes on the composer input.
 */
export function useLongPasteOffer(onFiles: (files: File[]) => void): { onPaste: (event: ClipboardEvent<HTMLElement>) => void; offer: ReactNode } {
  const aui = useAui()
  const [pending, setPending] = useState<LongPasteOffer | null>(null)
  const offer = pending ? (
    <div className="composer-rejected-chips">
      <span className="attachment-chip composer-long-paste-offer">
        <FileText size={14} aria-hidden="true" />
        <span className="attachment-chip-reason">{`That paste is ${pending.text.length.toLocaleString('en-US')} characters.`}</span>
        <TextButton
          onClick={() => {
            onFiles([longPasteFile(pending)])
            aui.composer().setText(textWithoutPaste(aui.composer().getState().text, pending))
            setPending(null)
          }}
        >
          Attach as file
        </TextButton>
        <button type="button" className="button-base button-icon-inline button-chip button-x" title="Dismiss" aria-label="Dismiss" onClick={() => setPending(null)}>
          <X size={12} aria-hidden="true" />
        </button>
      </span>
    </div>
  ) : null
  return { onPaste: (event) => setPending(longPasteOffer(event.clipboardData.getData('text/plain'))), offer }
}

/**
 * Dragging files over the chat panel shows an overlay, and a drop anywhere on the panel attaches
 * (design §3); the composer's own dropzone keeps a drop on the composer. `dropProps` go on the
 * panel's root, `overlay` renders inside it. Dropped files go to the composer, which checks each with
 * `inspectIntakeFile` (src/domain/fileIntake.ts); this hook never inspects a file.
 */
export function useChatDropOverlay(disabled: boolean, onFiles: (files: File[]) => void): { dropProps: HTMLAttributes<HTMLElement>; overlay: ReactNode } {
  const [depth, setDepth] = useState(0)
  const carries = (event: DragEvent<HTMLElement>) => !disabled && dragCarriesFiles(event.dataTransfer?.types)
  const dropProps: HTMLAttributes<HTMLElement> = {
    onDragEnter: (event) => { if (carries(event)) setDepth((d) => d + 1) },
    onDragOver: (event) => { if (carries(event)) event.preventDefault() },
    onDragLeave: (event) => { if (carries(event)) setDepth((d) => Math.max(0, d - 1)) },
    onDragEnd: () => setDepth(0),
    onDrop: (event) => {
      setDepth(0)
      if (!carries(event) || (event.target instanceof Element && event.target.closest('.composer-dropzone'))) return
      event.preventDefault()
      const files = Array.from(event.dataTransfer.files)
      if (files.length > 0) onFiles(files)
    },
  }
  const overlay = depth > 0 ? <div className="chat-drop-overlay" aria-hidden="true">Drop to attach — images, PDF, Office, email, text</div> : null
  return { dropProps, overlay }
}

/** Adds picked files to the thread's composer; its adapter refuses what intake refuses (the red chips show why). */
export function useAddComposerFiles(): (files: File[]) => void {
  const aui = useAui()
  return (files) => {
    // best-effort: the composer adapter shows a refused file as a red chip
    for (const file of files) void aui.composer().addAttachment(file).catch(() => undefined)
  }
}
