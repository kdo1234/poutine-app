import { render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PaperInkViewer } from './PaperInkViewer'
import { paperInkDocumentSize, paperInkStrokeCount } from './paperInkViewerModel'
import type { PaperInkDocument } from '../domain/types'

const point = { x: 8, y: 10, pressure: 0.5, tiltX: 0, tiltY: 0, timestamp: '2026-06-01T12:00:00.000Z' }

function inkDocument(overrides: Partial<PaperInkDocument> = {}): PaperInkDocument {
  return {
    format: 'poutine.paperInk.v2',
    paperId: 'paper_1',
    createdAt: '2026-06-01T12:00:00.000Z',
    updatedAt: '2026-06-01T12:00:00.000Z',
    tableLayout: {
      columns: [
        { key: 'type', label: 'Type', width: 80, minimumWidth: 72 },
        { key: 'title', label: 'Title', width: 220, minimumWidth: 180 },
      ],
    },
    headerCells: [
      {
        key: 'name',
        extractedText: '',
        recognitionStatus: 'idle',
        updatedAt: '2026-06-01T12:00:00.000Z',
        strokes: [
          { strokeId: 'stroke_header', tool: 'pen', color: '#111111', points: [point] },
        ],
      },
    ],
    rows: [
      {
        rowId: 'row_1',
        type: 'task',
        startOffset: 120,
        endOffset: 208,
        height: 88,
        cells: [
          {
            key: 'title',
            extractedText: 'Task',
            recognitionStatus: 'recognized',
            updatedAt: '2026-06-01T12:00:00.000Z',
            strokes: [
              { strokeId: 'stroke_row_1', tool: 'pen', color: '#111111', points: [{ ...point, x: 16, y: 20 }] },
              { strokeId: 'stroke_row_2', tool: 'marker', color: '#111111', points: [{ ...point, x: 18, y: 24 }] },
            ],
          },
        ],
      },
    ],
    ...overrides,
  }
}

describe('PaperInkViewer helpers', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    })
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      arc: vi.fn(),
      beginPath: vi.fn(),
      clearRect: vi.fn(),
      fill: vi.fn(),
      fillRect: vi.fn(),
      fillText: vi.fn(),
      lineTo: vi.fn(),
      moveTo: vi.fn(),
      restore: vi.fn(),
      save: vi.fn(),
      scale: vi.fn(),
      setTransform: vi.fn(),
      stroke: vi.fn(),
      strokeRect: vi.fn(),
      translate: vi.fn(),
    } as unknown as CanvasRenderingContext2D)) as unknown as typeof HTMLCanvasElement.prototype.getContext
  })

  it('counts header and row strokes', () => {
    expect(paperInkStrokeCount(inkDocument())).toBe(3)
  })

  it('sizes the drawing from the table columns and row offsets below the header', () => {
    expect(paperInkDocumentSize(inkDocument())).toEqual({
      width: 300,
      height: 304,
    })
  })

  it('renders an optional top-right header action', () => {
    render(createElement(PaperInkViewer, {
      document: inkDocument(),
      headerAction: createElement('button', { type: 'button' }, 'Close viewer'),
    }))

    expect(screen.getByRole('button', { name: 'Close viewer' })).toBeInTheDocument()
  })
})
