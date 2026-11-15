import { useCallback, useEffect, useRef, useState } from 'react'
import { useOverlayLayer } from './modalLayer'
import { createCaptureStability } from '../domain/captureStability'
import type { CapturedPage } from '../domain/ocrTypes'
import type { CaptureDockSide } from '../platform/captureIpcChannels'
import type { CaptureWindowParams } from '../platform/captureWindowHash'
import { openCameraStream } from '../platform/permissionRequests'
import { browserCaptureEngine, type CaptureEngine } from '../services/captureFrame'
import { loadCapturePreferences, saveCapturePreference } from '../services/capturePreferences'
import { CapturePagesReview } from './CapturePagesReview'
import { SelectInput, SettingsToggleRow, StatusLine } from './FormAtoms'
import { TextButton } from './TextButton'
import '../styles/camera-capture.css'

/** What the window asks of main (the preload's capture methods) and of the document corrector (CAM-2, feature-detected). */
export type CaptureWindowPlatform = {
  finishCapture: (pages: CapturedPage[]) => Promise<unknown>
  cancelCapture: () => Promise<unknown>
  dockCaptureWindow: (side: CaptureDockSide) => Promise<unknown>
  correctDocumentImage?: (bytes: Uint8Array) => Promise<Uint8Array | null>
}

export type CameraCaptureWindowProps = {
  params: CaptureWindowParams
  platform: CaptureWindowPlatform
  /** Opens the camera with these video constraints (default: the permission owner's `openCameraStream`). */
  openCamera?: (video: MediaTrackConstraints) => Promise<MediaStream>
  mediaDevices?: Pick<MediaDevices, 'enumerateDevices'>
  engine?: CaptureEngine
  now?: () => number
  sampleIntervalMs?: number
}

type Camera = { id: string; label: string }

const ringRadius = 16
const ringLength = 2 * Math.PI * ringRadius

function isFormControl(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest('button, select, input, textarea') !== null
}

/**
 * The renderer of the docked Mac capture window (docs/camera-capture-ocr-design.md, D10, D11;
 * electron/captureWindow.ts). A live preview that is not mirrored, a full-width shutter under it,
 * Space to capture, auto-capture once the page is still (src/domain/captureStability.ts), a camera
 * picker, document mode and the dock side; after each photo it shows CapturePagesReview.
 */
export function CameraCaptureWindow({ params, platform, openCamera = openCameraStream, mediaDevices, engine = browserCaptureEngine, now = () => performance.now(), sampleIntervalMs = 100 }: CameraCaptureWindowProps) {
  const devices = mediaDevices ?? navigator.mediaDevices
  const [preferences] = useState(loadCapturePreferences)
  const [cameraId, setCameraId] = useState(preferences.cameraId)
  const [autoCapture, setAutoCapture] = useState(preferences.autoCapture)
  const [documentMode, setDocumentMode] = useState(preferences.documentMode || params.mode === 'document')
  const [dockSide, setDockSide] = useState<CaptureDockSide>(preferences.dockSide)
  const [cameras, setCameras] = useState<Camera[]>([])
  const [error, setError] = useState<string | null>(null)
  const [pages, setPages] = useState<CapturedPage[]>([])
  const [reviewing, setReviewing] = useState(false)
  const [progress, setProgress] = useState(0)
  const videoRef = useRef<HTMLVideoElement>(null)
  const rootRef = useRef<HTMLElement>(null)
  const stability = useRef(createCaptureStability())
  const busy = useRef(false)

  useEffect(() => {
    if (preferences.dockSide !== params.side) {
      void platform.dockCaptureWindow(preferences.dockSide).catch(() => setError('The window could not move to the other side.'))
    }
    // The window opens on the side main remembers, then follows this device's choice.
  }, [platform, params.side, preferences.dockSide])

  useEffect(() => {
    let stream: MediaStream | null = null
    let cancelled = false
    void (async () => {
      try {
        stream = await openCamera({ ...(cameraId ? { deviceId: { ideal: cameraId } } : {}), width: { ideal: 3840 }, height: { ideal: 2160 } })
        if (cancelled) {
          for (const track of stream.getTracks()) track.stop()
          return
        }
        if (videoRef.current) videoRef.current.srcObject = stream
        setError(null)
        const all = await devices.enumerateDevices()
        if (!cancelled) setCameras(all.filter((device) => device.kind === 'videoinput').map((device, index) => ({ id: device.deviceId, label: device.label || `Camera ${index + 1}` })))
      } catch {
        // best-effort: shown to the person below; the window stays open so they can pick another camera or cancel
        if (!cancelled) setError('The camera could not start. Choose another camera, or check System Settings > Privacy & Security > Camera.')
      }
    })()
    return () => {
      cancelled = true
      for (const track of stream?.getTracks() ?? []) track.stop()
    }
  }, [cameraId, devices, openCamera])

  const takePage = useCallback(async () => {
    const video = videoRef.current
    if (!video || busy.current) return
    busy.current = true
    try {
      let page = await engine.encode(video)
      if (!page) return
      if (documentMode && platform.correctDocumentImage) {
        try {
          const corrected = await platform.correctDocumentImage(page.bytes)
          if (corrected) page = { ...(await engine.imageSize(corrected)), bytes: corrected, mimeType: 'image/jpeg' }
        } catch {
          // best-effort: no page rectangle found or the corrector failed: keep the photo as taken
        }
      }
      const taken = page
      stability.current.reset()
      setProgress(0)
      setPages((current) => [...current, taken])
      setReviewing(true)
    } finally {
      busy.current = false
    }
  }, [engine, platform, documentMode])

  useEffect(() => {
    if (!autoCapture || reviewing) return undefined
    const timer = setInterval(() => {
      const video = videoRef.current
      const frame = video ? engine.sample(video) : null
      if (!frame) return
      const state = stability.current.step(frame, now())
      setProgress(state.progress)
      if (state.phase === 'fire') void takePage()
    }, sampleIntervalMs)
    return () => clearInterval(timer)
  }, [autoCapture, reviewing, engine, now, sampleIntervalMs, takePage])

  useEffect(() => {
    if (reviewing) return undefined
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === ' ' && !isFormControl(event.target)) {
        event.preventDefault()
        void takePage()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [reviewing, takePage])
  // Escape cancels while the camera shows; the review step owns its own layer.
  useOverlayLayer(rootRef, !reviewing, { onEscape: () => void platform.cancelCapture(), restoreFocus: false })

  const choose = <K extends 'cameraId' | 'autoCapture' | 'documentMode' | 'dockSide'>(key: K, value: Parameters<typeof saveCapturePreference<K>>[1]) => saveCapturePreference(key, value)
  const dockTo = (side: CaptureDockSide) => {
    setDockSide(side)
    choose('dockSide', side)
    void platform.dockCaptureWindow(side)
  }
  const removePage = (index: number) => {
    const next = pages.filter((_, i) => i !== index)
    setPages(next)
    if (next.length === 0) setReviewing(false)
  }
  const retake = () => {
    setPages((current) => current.slice(0, -1))
    setReviewing(false)
  }

  return (
    <main ref={rootRef} className="app-shell camera-capture" aria-label="Camera">
      <div className="camera-capture-view" hidden={reviewing}>
        <div className="camera-capture-preview-frame">
          <video ref={videoRef} className="camera-capture-preview" autoPlay playsInline muted aria-label="Camera preview" />
          {autoCapture && progress > 0 ? (
            <svg className="camera-capture-ring" viewBox="0 0 40 40" role="progressbar" aria-label="Auto-capture countdown" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
              <circle className="camera-capture-ring-track" cx="20" cy="20" r={ringRadius} />
              <circle className="camera-capture-ring-progress" cx="20" cy="20" r={ringRadius} strokeDasharray={ringLength} strokeDashoffset={ringLength * (1 - progress)} />
            </svg>
          ) : null}
        </div>
        {error ? <StatusLine error role="alert" className="camera-capture-error">{error}</StatusLine> : null}
        <TextButton className="camera-capture-shutter" onClick={() => void takePage()}>Take photo</TextButton>
        <div className="camera-capture-options">
          <SelectInput label="Camera" value={cameraId ?? ''} onChange={(id) => { setCameraId(id || null); choose('cameraId', id || null) }}>
            {cameras.length === 0 ? <option value="">Default camera</option> : null}
            {cameras.map((camera) => <option key={camera.id} value={camera.id}>{camera.label}</option>)}
          </SelectInput>
          <SettingsToggleRow title="Auto-capture" description="Takes the photo when the page is still for a second." checked={autoCapture} onChange={(on) => { setAutoCapture(on); choose('autoCapture', on) }} />
          <SettingsToggleRow title="Document mode" description="Finds the page edges and straightens it." checked={documentMode} onChange={(on) => { setDocumentMode(on); choose('documentMode', on) }} />
          <TextButton variant="subtle" onClick={() => dockTo(dockSide === 'left' ? 'right' : 'left')}>{dockSide === 'left' ? 'Dock right' : 'Dock left'}</TextButton>
          <TextButton variant="subtle" onClick={() => void platform.cancelCapture()}>Cancel</TextButton>
        </div>
      </div>
      {reviewing ? (
        <CapturePagesReview
          pages={pages}
          onAddPage={() => setReviewing(false)}
          onRetake={retake}
          onRemove={removePage}
          onDone={() => void platform.finishCapture(pages)}
          onCancel={() => void platform.cancelCapture()}
        />
      ) : null}
    </main>
  )
}
