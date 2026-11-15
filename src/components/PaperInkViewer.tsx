import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode, type WheelEvent } from 'react'
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react'
import { cx } from '../app/uiText'
import type { PaperInkCellKey, PaperInkDocument, PaperInkStroke } from '../domain/types'
import { paperInkDocumentSize, paperInkHeaderHeight, paperInkStrokeCount } from './paperInkViewerModel'

const minimumScale = 0.25
const maximumScale = 4

type Viewport = {
  scale: number
  x: number
  y: number
}

type Size = {
  width: number
  height: number
}

type CanvasPoint = {
  x: number
  y: number
}

type ViewerGesture =
  | { mode: 'pan'; pointerId: number; start: CanvasPoint; viewport: Viewport }
  | { mode: 'pinch'; distance: number; center: CanvasPoint; viewport: Viewport }

function clampScale(value: number) {
  return Math.min(maximumScale, Math.max(minimumScale, value))
}

function initialViewport(document: PaperInkDocument, size: Size): Viewport {
  const documentSize = paperInkDocumentSize(document)
  const scale = clampScale(Math.min(size.width / documentSize.width, size.height / documentSize.height, 1))
  return {
    scale,
    x: Math.max(12, (size.width - documentSize.width * scale) / 2),
    y: 12,
  }
}

function strokeWidth(stroke: PaperInkStroke) {
  if (stroke.tool === 'marker') return 5
  if (stroke.tool === 'pencil') return 1.5
  return 2.25
}

function strokeAlpha(stroke: PaperInkStroke) {
  return stroke.tool === 'marker' ? 0.5 : 1
}

function drawStroke(ctx: CanvasRenderingContext2D, stroke: PaperInkStroke, yOffset: number) {
  if (stroke.tool === 'eraser' || stroke.points.length === 0) return
  ctx.save()
  ctx.globalAlpha = strokeAlpha(stroke)
  ctx.strokeStyle = stroke.color || '#1f1a14'
  ctx.fillStyle = stroke.color || '#1f1a14'
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.lineWidth = strokeWidth(stroke)
  const [onlyPoint] = stroke.points
  if (stroke.points.length === 1 && onlyPoint) {
    const point = onlyPoint
    ctx.beginPath()
    ctx.arc(point.x, point.y + yOffset, ctx.lineWidth, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
    return
  }
  ctx.beginPath()
  stroke.points.forEach((point, index) => {
    if (index === 0) ctx.moveTo(point.x, point.y + yOffset)
    else ctx.lineTo(point.x, point.y + yOffset)
  })
  ctx.stroke()
  ctx.restore()
}

function drawCellText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number) {
  const trimmed = text.trim()
  if (!trimmed) return
  ctx.save()
  ctx.fillStyle = '#766d62'
  ctx.font = '13px system-ui, -apple-system, BlinkMacSystemFont, sans-serif'
  ctx.textBaseline = 'top'
  ctx.fillText(trimmed.slice(0, 80), x + 8, y + 8, Math.max(1, width - 16))
  ctx.restore()
}

function drawGrid(ctx: CanvasRenderingContext2D, document: PaperInkDocument) {
  const size = paperInkDocumentSize(document)
  const columns = document.tableLayout?.columns ?? []
  ctx.save()
  ctx.fillStyle = '#fffdf8'
  ctx.fillRect(0, 0, size.width, size.height)
  ctx.strokeStyle = '#d9cdbc'
  ctx.lineWidth = 1
  ctx.strokeRect(0, 0, size.width, paperInkHeaderHeight)
  ctx.fillStyle = '#f7f0e6'
  ctx.fillRect(0, paperInkHeaderHeight - 28, size.width, 28)
  let x = 0
  columns.forEach((column) => {
    ctx.strokeRect(x, paperInkHeaderHeight - 28, column.width, 28)
    ctx.fillStyle = '#766d62'
    ctx.font = '12px system-ui, -apple-system, BlinkMacSystemFont, sans-serif'
    ctx.fillText(column.label, x + 8, paperInkHeaderHeight - 10, Math.max(1, column.width - 16))
    x += column.width
  })
  document.rows.forEach((row) => {
    const y = paperInkHeaderHeight + row.startOffset
    ctx.strokeRect(0, y, size.width, row.height)
    let columnX = 0
    columns.forEach((column) => {
      ctx.strokeRect(columnX, y, column.width, row.height)
      const cell = row.cells.find((item) => item.key === columnKeyToCellKey(column.key))
      drawCellText(ctx, cell?.generatedText || cell?.extractedText || '', columnX, y, column.width)
      columnX += column.width
    })
  })
  ctx.restore()
}

function columnKeyToCellKey(key: string): PaperInkCellKey {
  if (key === 'type') return 'rowType'
  if (key === 'title') return 'title'
  return key as PaperInkCellKey
}

function drawDocument(ctx: CanvasRenderingContext2D, document: PaperInkDocument, viewport: Viewport, size: Size) {
  const ratio = window.devicePixelRatio || 1
  ctx.save()
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx.clearRect(0, 0, size.width, size.height)
  ctx.fillStyle = '#ebe4d8'
  ctx.fillRect(0, 0, size.width, size.height)
  ctx.translate(viewport.x, viewport.y)
  ctx.scale(viewport.scale, viewport.scale)
  if (document.layout === 'freeform') {
    const documentSize = paperInkDocumentSize(document)
    ctx.fillStyle = '#fffdf8'
    ctx.fillRect(0, 0, documentSize.width, documentSize.height)
    ctx.strokeStyle = '#d9cdbc'
    ctx.lineWidth = 1
    ctx.strokeRect(0, 0, documentSize.width, documentSize.height)
    ;(document.strokes ?? []).forEach((stroke) => drawStroke(ctx, stroke, 0))
    ctx.restore()
    return
  }
  drawGrid(ctx, document)
  document.headerCells.forEach((cell) => {
    cell.strokes.forEach((stroke) => drawStroke(ctx, stroke, 0))
  })
  document.rows.forEach((row) => {
    row.cells.forEach((cell) => {
      cell.strokes.forEach((stroke) => drawStroke(ctx, stroke, paperInkHeaderHeight))
    })
  })
  ctx.restore()
}

function pointFromCanvas(event: { clientX: number; clientY: number }, canvas: HTMLCanvasElement) {
  const rect = canvas.getBoundingClientRect()
  return {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  }
}

function distanceBetween(a: CanvasPoint, b: CanvasPoint) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function midpoint(a: CanvasPoint, b: CanvasPoint) {
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
  }
}

function zoomViewportAt(viewport: Viewport, nextScale: number, center: CanvasPoint): Viewport {
  const scale = clampScale(nextScale)
  const worldX = (center.x - viewport.x) / viewport.scale
  const worldY = (center.y - viewport.y) / viewport.scale
  return {
    scale,
    x: center.x - worldX * scale,
    y: center.y - worldY * scale,
  }
}

export function PaperInkViewer({ className, document, headerAction, id, status }: { className?: string; document: PaperInkDocument; headerAction?: ReactNode; id?: string; status?: string }) {
  const shellRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const pointersRef = useRef(new Map<number, CanvasPoint>())
  const gestureRef = useRef<ViewerGesture | null>(null)
  const viewportRef = useRef<Viewport | null>(null)
  const [size, setSize] = useState<Size>({ width: 1, height: 1 })
  const [viewport, setViewport] = useState<Viewport>(() => initialViewport(document, { width: 720, height: 420 }))

  useEffect(() => {
    viewportRef.current = viewport
  }, [viewport])

  useEffect(() => {
    const element = shellRef.current
    if (!element) return
    const update = () => {
      const rect = element.getBoundingClientRect()
      setSize({ width: Math.max(1, rect.width), height: Math.max(1, rect.height) })
    }
    queueMicrotask(update)
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    let disposed = false
    queueMicrotask(() => {
      if (!disposed) setViewport(initialViewport(document, size))
    })
    return () => { disposed = true }
  }, [document, size])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ratio = window.devicePixelRatio || 1
    canvas.width = Math.max(1, Math.floor(size.width * ratio))
    canvas.height = Math.max(1, Math.floor(size.height * ratio))
    canvas.style.width = `${size.width}px`
    canvas.style.height = `${size.height}px`
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    drawDocument(ctx, document, viewport, size)
  }, [document, size, viewport])

  const zoomAt = useCallback((nextScale: number, center: { x: number; y: number }) => {
    setViewport((current) => {
      const next = zoomViewportAt(current, nextScale, center)
      viewportRef.current = next
      return next
    })
  }, [])

  const center = () => ({ x: size.width / 2, y: size.height / 2 })

  function handleWheel(event: WheelEvent<HTMLCanvasElement>) {
    event.preventDefault()
    const canvas = canvasRef.current
    if (!canvas) return
    const pointer = pointFromCanvas(event, canvas)
    const delta = event.deltaY > 0 ? 0.88 : 1.12
    zoomAt(viewport.scale * delta, pointer)
  }

  function handlePointerDown(event: PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current
    if (!canvas) return
    const point = pointFromCanvas(event, canvas)
    pointersRef.current.set(event.pointerId, point)
    canvas.setPointerCapture(event.pointerId)
    const pointers = [...pointersRef.current.values()]
    const [first, second] = pointers
    if (first && second) {
      gestureRef.current = {
        mode: 'pinch',
        distance: Math.max(1, distanceBetween(first, second)),
        center: midpoint(first, second),
        viewport: viewportRef.current ?? viewport,
      }
      return
    }
    gestureRef.current = { mode: 'pan', pointerId: event.pointerId, start: point, viewport: viewportRef.current ?? viewport }
  }

  function handlePointerMove(event: PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current
    const gesture = gestureRef.current
    if (!canvas || !gesture || !pointersRef.current.has(event.pointerId)) return
    const point = pointFromCanvas(event, canvas)
    pointersRef.current.set(event.pointerId, point)
    if (gesture.mode === 'pinch') {
      const pointers = [...pointersRef.current.values()]
      const [first, second] = pointers
      if (!first || !second) return
      const nextDistance = Math.max(1, distanceBetween(first, second))
      const nextCenter = midpoint(first, second)
      const nextScale = gesture.viewport.scale * (nextDistance / gesture.distance)
      const next = zoomViewportAt(gesture.viewport, nextScale, gesture.center)
      const shifted = {
        ...next,
        x: next.x + nextCenter.x - gesture.center.x,
        y: next.y + nextCenter.y - gesture.center.y,
      }
      viewportRef.current = shifted
      setViewport(shifted)
      return
    }
    if (gesture.pointerId !== event.pointerId) return
    const next = {
      ...gesture.viewport,
      x: gesture.viewport.x + point.x - gesture.start.x,
      y: gesture.viewport.y + point.y - gesture.start.y,
    }
    viewportRef.current = next
    setViewport(next)
  }

  function handlePointerUp(event: PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current
    pointersRef.current.delete(event.pointerId)
    if (canvas?.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
    const remaining = [...pointersRef.current.entries()]
    const [onlyEntry] = remaining
    if (remaining.length === 1 && onlyEntry) {
      const [pointerId, point] = onlyEntry
      gestureRef.current = { mode: 'pan', pointerId, start: point, viewport: viewportRef.current ?? viewport }
      return
    }
    const [firstEntry, secondEntry] = remaining
    if (firstEntry && secondEntry) {
      const first = firstEntry[1]
      const second = secondEntry[1]
      gestureRef.current = {
        mode: 'pinch',
        distance: Math.max(1, distanceBetween(first, second)),
        center: midpoint(first, second),
        viewport: viewportRef.current ?? viewport,
      }
      return
    }
    gestureRef.current = null
  }

  const hasInk = paperInkStrokeCount(document) > 0
  return (
    <section id={id} className={cx('page-ink-viewer', className)} aria-label="Page drawing">
      <div className="page-ink-viewer-toolbar">
        <strong>Drawing</strong>
        {status ? <span>{status}</span> : null}
        {!hasInk ? <span>No ink strokes saved.</span> : null}
        <div className="page-ink-viewer-actions">
          <button type="button" className="button-base button-icon-action" aria-label="Zoom out drawing" data-tooltip="Zoom out" onClick={() => zoomAt(viewport.scale / 1.2, center())}>
            <ZoomOut size={16} />
          </button>
          <button type="button" className="button-base button-icon-action" aria-label="Reset drawing view" data-tooltip="Reset view" onClick={() => setViewport(initialViewport(document, size))}>
            <RotateCcw size={16} />
          </button>
          <button type="button" className="button-base button-icon-action" aria-label="Zoom in drawing" data-tooltip="Zoom in" onClick={() => zoomAt(viewport.scale * 1.2, center())}>
            <ZoomIn size={16} />
          </button>
        </div>
        {headerAction}
      </div>
      <div ref={shellRef} className="page-ink-viewer-canvas-shell">
        <canvas
          ref={canvasRef}
          className="page-ink-viewer-canvas"
          aria-label="Page drawing canvas"
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        />
      </div>
    </section>
  )
}
