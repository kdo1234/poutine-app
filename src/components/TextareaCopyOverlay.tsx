import { useEffect, useState } from 'react'
import { Copy } from 'lucide-react'

type TextareaOverlayState = {
  textarea: HTMLTextAreaElement
  top: number
  left: number
}

const copyZoneWidth = 54
const copyZoneHeight = 42

export function TextareaCopyOverlay() {
  const [state, setState] = useState<TextareaOverlayState | null>(null)

  useEffect(() => {
    const hide = () => setState(null)
    const updateForPointer = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('.textarea-copy-overlay')) return
      const textarea = target?.closest('textarea') as HTMLTextAreaElement | null
      if (
        !textarea
        || textarea.disabled
        || textarea.closest('.assistant-composer-shell, .composer, .composer-input-wrap')
      ) {
        setState(null)
        return
      }
      const rect = textarea.getBoundingClientRect()
      const inTopRight = event.clientX >= rect.right - copyZoneWidth
        && event.clientX <= rect.right
        && event.clientY >= rect.top
        && event.clientY <= rect.top + copyZoneHeight
      if (!inTopRight) {
        setState(null)
        return
      }
      setState({
        textarea,
        top: rect.top + 6,
        left: rect.right - 32,
      })
    }
    document.addEventListener('pointermove', updateForPointer, { passive: true })
    document.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      document.removeEventListener('pointermove', updateForPointer)
      document.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
    }
  }, [])

  if (!state) return null

  return (
    <button
      type="button"
      className="button-base button-icon-inline textarea-copy-overlay"
      aria-label="Copy textarea"
      style={{ top: state.top, left: state.left }}
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => void navigator.clipboard?.writeText(state.textarea.value)}
    >
      <Copy size={13} />
    </button>
  )
}
