import { useCallback, useEffect, useRef, useState } from 'react'
import { Mic, Save, Square } from 'lucide-react'
import {
  idleRecordingState,
  PoutineCapture,
  type QuickCaptureRecordingState,
  type QuickCaptureRow,
} from '../../platform/nativeQuickCapture'
import { quickCaptureStatusLabel } from '../../domain/quickCaptureStatus'
import type { NativePluginListenerHandle } from '../../platform/nativeContracts.generated'
import { BottomSheet } from '../BottomSheet'
import { CaptureRecordingReadout } from '../DictationReadouts'
import { SectionHeader, SelectInput } from '../FormAtoms'
import { TextareaInput } from '../TextareaInput'
import { TextButton } from '../TextButton'
import { errorMessage } from '../../domain/errors'
import { publishAppNotice, publishTaskCreatedNotice, reportPermissionDenial } from '../../app/appNoticeStore'
import { speechModelDownloadNotice } from '../../domain/appNotices'
import { allowAppleSpeechModelDownload } from '../../services/engines/speechEngines'
import { markdownTextLines } from '../../domain/markdownLineEndings'
import { logRuntimeError } from '../../services/logger'

type CaptureVaultOption = { root: string; name: string }

type QuickCaptureSheetProps = {
  open: boolean
  vaults: readonly CaptureVaultOption[]
  onClose: () => void
}

type SaveAs = 'task' | 'note'

const savedRecordingNotice = 'Saved — transcribing on this device.'

/**
 * Quick capture sheet (Q1) — see docs/ui-component-strategy.md
 * "QuickCaptureSheet". Typed text and recordings go to the native outbox.
 * The pending list shows only captures that are not in the vault yet (and
 * recent saves, for "Make note"). The vault chooser sits with the actions;
 * one mounted vault is sent through the capture-settings call and not shown.
 */
export default function QuickCaptureSheet({ open, vaults, onClose }: QuickCaptureSheetProps) {
  const [text, setText] = useState('')
  const [saveAs, setSaveAs] = useState<SaveAs>('task')
  const [notice, setNotice] = useState('')
  const [noticeRole, setNoticeRole] = useState<'status' | 'alert'>('status')
  const [listAlert, setListAlert] = useState('')
  const [busy, setBusy] = useState(false)
  const [recording, setRecording] = useState<QuickCaptureRecordingState>(idleRecordingState)
  const [captures, setCaptures] = useState<QuickCaptureRow[]>([])
  const [captureVaultRoot, setCaptureVaultRoot] = useState('')
  const [lastUsedVaultRoot, setLastUsedVaultRoot] = useState('')
  const noticeEpoch = useRef(0)

  const showNotice = (text: string, role: 'status' | 'alert') => {
    noticeEpoch.current += 1
    setNotice(text)
    setNoticeRole(role)
  }

  const refresh = useCallback(async () => {
    const [list, settings] = await Promise.all([
      (async () => {
        try {
          const value = await PoutineCapture.listCaptures()
          return { ok: true as const, captures: value.captures }
        } catch (error: unknown) {
          return { ok: false as const, message: errorMessage(error) }
        }
      })(),
      PoutineCapture.getCaptureSettings().catch((error: unknown) => { logRuntimeError('settings.capture_read_failed', error); return null }),
    ])
    if (list.ok) {
      setCaptures(list.captures)
      setListAlert('')
      const missing = list.captures.find((capture) => capture.state === 'failed' && capture.lastErrorCode === 'asset-missing' && capture.lastError)
      if (missing?.lastError) publishAppNotice(speechModelDownloadNotice(missing.lastError))
    } else {
      setListAlert(list.message)
    }
    if (settings) {
      setCaptureVaultRoot(settings.captureVaultRoot ?? '')
      setLastUsedVaultRoot(settings.lastUsedVaultRoot ?? '')
    }
  }, [])

  useEffect(() => {
    if (!open) return
    let disposed = false
    const handles: Array<Promise<NativePluginListenerHandle>> = [
      PoutineCapture.addListener('recordingState', (state) => {
        if (disposed) return
        setRecording(state)
        if (state.state === 'idle' && state.message) {
          showNotice(state.message, state.message === savedRecordingNotice ? 'status' : 'alert')
        }
      }),
      PoutineCapture.addListener('capturesChanged', () => {
        if (!disposed) void refresh()
      }),
    ]
    void refresh()
    void (async () => {
      try {
        const state = await PoutineCapture.getRecordingState()
        if (!disposed) setRecording(state)
      } catch {
        // best-effort: the recording indicator stays idle when the plugin cannot answer
      }
    })()
    return () => {
      disposed = true
      for (const handle of handles) void (async () => {
        try {
          const listener = await handle
          return await listener.remove()
        } catch {
          // best-effort: removing a capture listener is cleanup
        }
      })()
    }
  }, [open, refresh])

  // One row per mounted vault. The old blank "Last used vault (name)" option repeated
  // whichever vault was already in this list.
  const vaultChoices = vaults.filter((vault, index) => vault.root !== '' && vaults.findIndex((other) => other.root === vault.root) === index)
  const singleVaultRoot = vaultChoices.length === 1 ? (vaultChoices[0]?.root ?? '') : ''
  useEffect(() => {
    if (!open || singleVaultRoot === '') return
    let cancelled = false
    void (async () => {
      try {
        await PoutineCapture.setCaptureSettings({ captureVaultRoot: singleVaultRoot })
        if (!cancelled) setCaptureVaultRoot(singleVaultRoot)
      } catch (error: unknown) {
        if (!cancelled) showNotice(errorMessage(error), 'alert')
      }
    })()
    return () => { cancelled = true }
  }, [open, singleVaultRoot])

  if (!open) return null

  const isRecording = recording.state === 'recording' || recording.state === 'paused'

  const save = async () => {
    const trimmed = text.trim()
    if (!trimmed) return
    setBusy(true)
    try {
      if (singleVaultRoot !== '') await PoutineCapture.setCaptureSettings({ captureVaultRoot: singleVaultRoot })
      const saved = await PoutineCapture.captureText({ text: trimmed, target: saveAs })
      setText('')
      // A task gets the standard Created · Open · Undo; Undo also discards the capture if it is not yet in the vault.
      showNotice(saved.taskId ? '' : 'Saved — it becomes a note in your Inbox.', 'status')
      if (saved.taskId) publishTaskCreatedNotice({ id: saved.taskId, name: markdownTextLines(trimmed)[0] ?? trimmed }, { captureId: saved.id })
      void refresh()
    } catch (error) {
      showNotice(errorMessage(error), 'alert')
    } finally {
      setBusy(false)
    }
  }

  const startRecording = async () => {
    showNotice('', 'status')
    try {
      if (singleVaultRoot !== '') await PoutineCapture.setCaptureSettings({ captureVaultRoot: singleVaultRoot })
      await PoutineCapture.startRecording({ target: saveAs })
    } catch (error) {
      // Z13: a denied microphone also leaves its notice (Open Settings) for after the sheet closes.
      reportPermissionDenial(error)
      showNotice(errorMessage(error), 'alert')
    }
  }

  const stopRecording = async () => {
    const epoch = noticeEpoch.current
    try {
      const saved = await PoutineCapture.stopRecording()
      if (noticeEpoch.current !== epoch || !saved.id) return
      showNotice(savedRecordingNotice, 'status')
    } catch (error) {
      if (noticeEpoch.current !== epoch) return
      showNotice(errorMessage(error), 'alert')
    }
  }

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action()
    } catch (error) {
      showNotice(errorMessage(error), 'alert')
    }
    void refresh()
  }

  const changeCaptureVault = (root: string) => {
    setCaptureVaultRoot(root)
    void run(() => PoutineCapture.setCaptureSettings({ captureVaultRoot: root }))
  }

  const selectedVaultRoot = vaultChoices.some((vault) => vault.root === captureVaultRoot)
    ? captureVaultRoot
    : vaultChoices.some((vault) => vault.root === lastUsedVaultRoot)
      ? lastUsedVaultRoot
      : (vaultChoices[0]?.root ?? '')

  return (
    <BottomSheet
      open
      title="Quick capture"
      size="md"
      dismissGesture
      onClose={onClose}
      className="quick-capture-sheet"
      bodyClassName="quick-capture-sheet-body"
      actions={(
        <>
          {isRecording ? (
            <div className="quick-capture-readout">
              <CaptureRecordingReadout recording={recording} onDiscard={() => void run(() => PoutineCapture.cancelRecording())} />
            </div>
          ) : null}
          {vaultChoices.length > 1 ? (
            <SelectInput className="quick-capture-vault" label="Capture vault" value={selectedVaultRoot} onChange={changeCaptureVault}>
              {vaultChoices.map((vault) => <option key={vault.root} value={vault.root}>{vault.name}</option>)}
            </SelectInput>
          ) : null}
          <div className="quick-capture-action-row">
            <SelectInput className="quick-capture-save-as" label="Save as" value={saveAs} onChange={(value) => setSaveAs(value === 'note' ? 'note' : 'task')}>
              <option value="task">Task</option>
              <option value="note">Note</option>
            </SelectInput>
            {isRecording ? (
              <TextButton icon={<Square size={16} />} onClick={() => void stopRecording()}>Stop</TextButton>
            ) : (
              <>
                <TextButton icon={<Mic size={16} />} onClick={() => void startRecording()}>Record</TextButton>
                <TextButton icon={<Save size={16} />} disabled={busy || !text.trim()} onClick={() => void save()}>Save</TextButton>
              </>
            )}
          </div>
        </>
      )}
    >
      <TextareaInput
        label="Capture"
        value={text}
        autoFocus
        rows={3}
        placeholder="Type a task — the first sentence becomes its title"
        onChange={setText}
      />
      {notice ? <p className="quick-capture-notice" role={noticeRole}>{notice}</p> : null}
      {listAlert ? <p className="quick-capture-notice" role="alert">{listAlert}</p> : null}
      {captures.length > 0 ? (
        <>
          <SectionHeader title="Pending captures" />
          <ul className="quick-capture-list">
            {captures.map((capture) => (
              <li key={capture.id} className="quick-capture-row" data-state={capture.state}>
                <span className="quick-capture-row-title">{capture.title}</span>
                <span className="quick-capture-row-status">{quickCaptureStatusLabel(capture)}</span>
                <span className="quick-capture-row-actions">
                  {capture.state === 'failed' && capture.lastErrorCode === 'asset-missing' ? (
                    <TextButton variant="subtle" onClick={() => void run(() => allowAppleSpeechModelDownload())}>Allow download</TextButton>
                  ) : null}
                  {capture.state === 'failed' ? (
                    <TextButton variant="subtle" onClick={() => void run(() => PoutineCapture.processCaptures())}>Retry</TextButton>
                  ) : null}
                  {capture.target === 'task' && capture.state !== 'recording' ? (
                    <TextButton variant="subtle" onClick={() => void run(() => PoutineCapture.makeNote({ id: capture.id }))}>Make note</TextButton>
                  ) : null}
                  {capture.state === 'failed' || capture.state === 'pending' ? (
                    <TextButton variant="danger" onClick={() => void run(() => PoutineCapture.discardCapture({ id: capture.id }))}>Discard</TextButton>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </BottomSheet>
  )
}
