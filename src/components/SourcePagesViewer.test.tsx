import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodedError } from '../domain/errorText/errorCore'
import { SourcePagesViewer } from './SourcePagesViewer'
import { serializeOcrRuns, sourcePagePaths } from '../domain/sourcePages'
import type { OcrRun } from '../domain/ocrTypes'
import type { SourcePage } from '../domain/types'

const files = new Map<string, string>()
vi.mock('../platform/platformApi', () => ({
  platformApi: () => ({ readFile: async (path: string) => { const text = files.get(path); if (text === undefined) throw new CodedError('ENOENT', 'missing'); return text } }),
  corePlatformApi: () => undefined,
}))
vi.mock('./FilePreview', () => ({ FilePreview: ({ target }: { target: { relativePath: string } }) => <img alt={target.relativePath} /> }))

const page = (id: string, extra: Partial<SourcePage> = {}): SourcePage => ({ id, width: 10, height: 10, ocrStatus: 'done', ocrEngine: 'apple-vision', ocrAt: '2026-11-12T10:00:00.000Z', ...extra })
const run = (engine: OcrRun['engine'], text: string): OcrRun => ({ engine, text, markdown: text, blocks: [], at: '2026-11-12T10:00:00.000Z' })
const pages = [page('pg_aaaaaa'), page('pg_bbbbbb'), page('pg_cccccc')]

function setup(overrides: Partial<Parameters<typeof SourcePagesViewer>[0]> = {}) {
  const handlers = { onSelect: vi.fn(), onReorder: vi.fn(), onChooseRun: vi.fn() }
  render(<SourcePagesViewer sourceId="source_1" title="Scan" pages={pages} vaultPath="/vault" index={1} disabled={false} {...handlers} {...overrides} />)
  return handlers
}

describe('SourcePagesViewer', () => {
  beforeEach(() => {
    files.clear()
    files.set(`/vault/${sourcePagePaths('source_1', 'pg_bbbbbb').text}`, 'Hello page two')
  })
  afterEach(cleanup)

  it('shows Page N of M, the page text and the engine that read it', async () => {
    setup()
    expect(screen.getByRole('status', { name: '' }).textContent).toBe('Page 2 of 3')
    await waitFor(() => expect(screen.getByText('Hello page two')).toBeTruthy())
    expect(screen.getByText('Read by Apple Vision')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /^Page \d of 3$/ })).toHaveLength(3)
  })

  it('Alt+Arrow on a thumbnail moves the page; Arrow alone selects the neighbour', async () => {
    const h = setup()
    const second = screen.getByRole('button', { name: 'Page 2 of 3' })
    fireEvent.keyDown(second, { key: 'ArrowLeft', altKey: true })
    expect(h.onReorder).toHaveBeenCalledWith(['pg_bbbbbb', 'pg_aaaaaa', 'pg_cccccc'], 'pg_bbbbbb')
    fireEvent.keyDown(second, { key: 'ArrowRight' })
    expect(h.onSelect).toHaveBeenCalledWith(2)
    expect(h.onReorder).toHaveBeenCalledTimes(1)
  })

  it('does not move a page while disabled', () => {
    const h = setup({ disabled: true })
    const second = screen.getByRole('button', { name: 'Page 2 of 3' })
    fireEvent.keyDown(second, { key: 'ArrowLeft', altKey: true })
    expect(h.onReorder).not.toHaveBeenCalled()
    fireEvent.keyDown(second, { key: 'ArrowLeft' })
    expect(h.onSelect).toHaveBeenCalledWith(0)
  })

  it('dragging a thumbnail onto another reorders', () => {
    const h = setup()
    const [first, , third] = screen.getAllByRole('button', { name: /^Page \d of 3$/ }) as [HTMLElement, HTMLElement, HTMLElement]
    fireEvent.dragStart(first)
    fireEvent.drop(third)
    expect(h.onReorder).toHaveBeenCalledWith(['pg_bbbbbb', 'pg_cccccc', 'pg_aaaaaa'], 'pg_aaaaaa')
  })

  it('a page the engines disagree on shows the review notice and a Vision / Ollama toggle that chooses the run', async () => {
    const reviewPages = [page('pg_aaaaaa'), page('pg_bbbbbb', { ocrStatus: 'review' }), page('pg_cccccc')]
    files.set(`/vault/${sourcePagePaths('source_1', 'pg_bbbbbb').runs}`, serializeOcrRuns({ runs: [run('apple-vision', 'one'), run('ollama:qwen2.5vl:7b', 'two')] }))
    const h = setup({ pages: reviewPages })
    expect(screen.getByText('Review: the engines disagree')).toBeTruthy()
    const ollama = await screen.findByRole('button', { name: 'Ollama' })
    expect(screen.getByRole('button', { name: 'Vision' }).getAttribute('aria-pressed')).toBe('true')
    await userEvent.click(ollama)
    expect(h.onChooseRun).toHaveBeenCalledWith('pg_bbbbbb', 1)
  })

  it('shows no toggle for a page read by one engine', async () => {
    setup()
    await waitFor(() => expect(screen.getByText('Hello page two')).toBeTruthy())
    expect(screen.getByText('Read by Apple Vision').textContent).toBe('Read by Apple Vision')
    expect(screen.queryByRole('group', { name: 'Text from' })).toBeNull()
  })
})
