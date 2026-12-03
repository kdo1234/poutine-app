import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { BottomSheet } from './BottomSheet'
import { CapturePagesReview } from './CapturePagesReview'
import { useDeviceClass } from '../app/deviceClassContext'
import { isMobileDeviceClass } from '../domain/deviceClass'
import type { CapturePorts, CaptureReviewDecision } from '../app/captureFlow'
import type { CapturedPage, CapturePagesRequest } from '../domain/ocrTypes'
import { platformApi } from '../platform/platformApi'
import { loadCapturePreferences } from '../services/capturePreferences'

type Pending = { pages: CapturedPage[]; resolve: (decision: CaptureReviewDecision) => void }

/**
 * The camera flow's window-side ports (src/app/captureFlow.ts): the platform's `capturePages` (the
 * Mac sends this device's stored dock side so the capture window opens there) and, on a touch device,
 * the review sheet that loops iOS photo mode (D11): the page taken, a strip of the pages so far, Add page / Retake / Done.
 * Render `sheet` once beside the entry points that use `ports`.
 */
export function useCaptureFlow(): { ports: CapturePorts; sheet: ReactNode; available: boolean } {
  const touch = isMobileDeviceClass(useDeviceClass())
  const [pending, setPending] = useState<Pending | null>(null)
  const api = platformApi()
  const capture = api?.capturePages

  const review = useCallback((pages: readonly CapturedPage[]) => new Promise<CaptureReviewDecision>((resolve) => {
    setPending({ pages: [...pages], resolve })
  }), [])

  const ports = useMemo<CapturePorts>(() => ({
    capturePages: (request: CapturePagesRequest) => {
      if (!capture) return Promise.reject(Object.assign(new Error('No camera is available.'), { code: 'camera-unavailable' }))
      return capture({ ...request, dockSide: loadCapturePreferences().dockSide })
    },
    ...(touch ? { review } : {}),
  }), [capture, review, touch])

  const settle = (decision: CaptureReviewDecision) => {
    setPending(null)
    pending?.resolve(decision)
  }

  const sheet = pending ? (
    <BottomSheet open title="Photos" size="lg" onClose={() => settle({ action: 'cancel' })}>
      <CapturePagesReview
        pages={pending.pages}
        onAddPage={() => settle({ action: 'add', pages: pending.pages })}
        onRetake={() => settle({ action: 'add', pages: pending.pages.slice(0, -1) })}
        onRemove={(index) => {
          const pages = pending.pages.filter((_, at) => at !== index)
          if (pages.length === 0) settle({ action: 'add', pages })
          else setPending({ ...pending, pages })
        }}
        onDone={() => settle({ action: 'done', pages: pending.pages })}
        onCancel={() => settle({ action: 'cancel' })}
      />
    </BottomSheet>
  ) : null

  return { ports, sheet, available: Boolean(capture) }
}
