import { useCallback, useEffect, useRef, useState } from 'react'
import { Camera, File, ScanText } from 'lucide-react'
import { BottomSheet } from './BottomSheet'
import { MenuItem } from './FormAtoms'
import { useCaptureFlow } from './useCaptureFlow'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import { captureIntoSource } from '../app/captureFlow'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import { registerCameraSourceHandler, registerSourceAddHandler } from '../app/cameraSourceRequest'
import { windowSourcePageStore } from '../services/sourcePageWindowPort'

/**
 * Answers "From Camera…" in the Sources menu: captures pages, saves ONE image source and opens it.
 * It renders only the iOS review sheet (nothing on the Mac, whose capture window reviews).
 */
export function CameraSourceHost() {
  const { ports, sheet } = useCaptureFlow()
  const { vaultPath, workspaceReady } = useVaultSettings()
  const { openObjectKindPanel } = useNavigation()
  const latest = useRef({ ports, vaultPath, workspaceReady, openObjectKindPanel })
  useEffect(() => { latest.current = { ports, vaultPath, workspaceReady, openObjectKindPanel } })
  const capture = useCallback((mode: 'photo' | 'document') => {
    const current = latest.current
    if (!current.workspaceReady) return
    void (async () => {
      try {
        const source = await captureIntoSource(current.ports, windowSourcePageStore(current.vaultPath), { mode })
        if (source) current.openObjectKindPanel('source', source.id)
      } catch (error: unknown) {
        reportUiPromiseFailure(error)
      }
    })()
  }, [])
  useEffect(() => registerCameraSourceHandler(capture), [capture])
  const [addSheet, setAddSheet] = useState<{ importFile: () => void } | null>(null)
  useEffect(() => registerSourceAddHandler((importFile) => setAddSheet({ importFile })), [])
  const choose = (run: () => void) => { setAddSheet(null); run() }
  return (
    <>
      {sheet}
      <BottomSheet open={addSheet !== null} title="Add Source" size="sm" dismissGesture onClose={() => setAddSheet(null)} className="note-attach-sheet">
        <div className="note-styles-list" role="group" aria-label="Add Source">
          <MenuItem role={null} bare className="button-base note-style-row" onClick={() => choose(() => addSheet?.importFile())}>
            <span className="note-style-row-icon"><File aria-hidden="true" /></span><span>Import File…</span>
          </MenuItem>
          <MenuItem role={null} bare className="button-base note-style-row" onClick={() => choose(() => capture('photo'))}>
            <span className="note-style-row-icon"><Camera aria-hidden="true" /></span><span>Take Photo…</span>
          </MenuItem>
          <MenuItem role={null} bare className="button-base note-style-row" onClick={() => choose(() => capture('document'))}>
            <span className="note-style-row-icon"><ScanText aria-hidden="true" /></span><span>Scan Document…</span>
          </MenuItem>
        </div>
      </BottomSheet>
    </>
  )
}
