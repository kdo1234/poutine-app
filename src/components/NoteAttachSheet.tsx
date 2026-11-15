import { useRef } from 'react'
import { Camera, File, Images, Library, ScanText } from 'lucide-react'
import { BottomSheet } from './BottomSheet'
import { FileInput, MenuItem } from './FormAtoms'

export type NoteAttachSource = 'photo' | 'camera' | 'file'

/**
 * The note editor's Attach sheet on iPhone and iPad (Insert > Attach, and Attach on the bottom
 * bar) and the chat composer's ⊕ sheet: the photo library, the camera or a file. The chosen
 * files go to `onAttachFiles`. With `onVault` a "From Vault…" row follows (the chat composer).
 */
export function NoteAttachSheet({ open, onClose, onAttachFiles, onVault, onCapture }: {
  open: boolean
  onClose: () => void
  onAttachFiles?: (files: File[], source: NoteAttachSource) => void
  onVault?: () => void
  /** With it, Take Photo opens the camera flow (src/app/captureFlow.ts) and Scan Document follows; without it Take Photo uses the system camera input. */
  onCapture?: (mode: 'photo' | 'document') => void
}) {
  const photoInputRef = useRef<HTMLInputElement | null>(null)
  const cameraInputRef = useRef<HTMLInputElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  function pick(source: NoteAttachSource) {
    onClose()
    if (source === 'camera' && onCapture) {
      onCapture('photo')
      return
    }
    const input = source === 'photo' ? photoInputRef.current : source === 'camera' ? cameraInputRef.current : fileInputRef.current
    input?.click()
  }

  return (
    <>
      <BottomSheet open={open} title="Attach" size="sm" dismissGesture onClose={onClose} className="note-attach-sheet">
        <div className="note-styles-list" role="group" aria-label="Attach">
          <MenuItem role={null} bare className="button-base note-style-row" onClick={() => pick('photo')}>
            <span className="note-style-row-icon"><Images aria-hidden="true" /></span><span>Photo Library</span>
          </MenuItem>
          <MenuItem role={null} bare className="button-base note-style-row" onClick={() => pick('camera')}>
            <span className="note-style-row-icon"><Camera aria-hidden="true" /></span><span>Take Photo</span>
          </MenuItem>
          {onCapture ? (
            <MenuItem role={null} bare className="button-base note-style-row" onClick={() => { onClose(); onCapture('document') }}>
              <span className="note-style-row-icon"><ScanText aria-hidden="true" /></span><span>Scan Document</span>
            </MenuItem>
          ) : null}
          <MenuItem role={null} bare className="button-base note-style-row" onClick={() => pick('file')}>
            <span className="note-style-row-icon"><File aria-hidden="true" /></span><span>File</span>
          </MenuItem>
          {onVault ? (
            <MenuItem role={null} bare className="button-base note-style-row" onClick={() => { onClose(); onVault() }}>
              <span className="note-style-row-icon"><Library aria-hidden="true" /></span><span>From Vault…</span>
            </MenuItem>
          ) : null}
        </div>
      </BottomSheet>
      <FileInput ref={photoInputRef} accept="image/*" multiple onFiles={(files) => onAttachFiles?.(files, 'photo')} />
      <FileInput ref={cameraInputRef} accept="image/*" capture="environment" onFiles={(files) => onAttachFiles?.(files, 'camera')} />
      <FileInput ref={fileInputRef} multiple onFiles={(files) => onAttachFiles?.(files, 'file')} />
    </>
  )
}
