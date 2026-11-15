import { describe, expect, it } from 'vitest'
import { droppedPageIds, indexAfterReorder, movedPageIds, ocrEngineLabel, pageCounterLabel, pageRunChoices, pageStatusText, reviewNoticeText } from './sourcePagesModel'
import type { OcrRun } from '../domain/ocrTypes'
import type { SourcePage } from '../domain/types'

const page = (id: string, extra: Partial<SourcePage> = {}): SourcePage => ({ id, width: 10, height: 10, ocrStatus: 'done', ...extra })
const run = (engine: OcrRun['engine']): OcrRun => ({ engine, text: 't', markdown: 't', blocks: [], at: '2026-11-12T10:00:00.000Z' })

describe('source pages model', () => {
  it('counts pages from one', () => {
    expect(pageCounterLabel(1, 5)).toBe('Page 2 of 5')
  })

  it('moves a page one place and refuses at the ends', () => {
    const pages = [page('pg_a'), page('pg_b'), page('pg_c')]
    expect(movedPageIds(pages, 'pg_b', -1)).toEqual(['pg_b', 'pg_a', 'pg_c'])
    expect(movedPageIds(pages, 'pg_b', 1)).toEqual(['pg_a', 'pg_c', 'pg_b'])
    expect(movedPageIds(pages, 'pg_a', -1)).toBeNull()
    expect(movedPageIds(pages, 'pg_c', 1)).toBeNull()
    expect(movedPageIds(pages, 'pg_x', 1)).toBeNull()
  })

  it('drops a page on another page, and not on itself', () => {
    const pages = [page('pg_a'), page('pg_b'), page('pg_c')]
    expect(droppedPageIds(pages, 'pg_a', 'pg_c')).toEqual(['pg_b', 'pg_c', 'pg_a'])
    expect(droppedPageIds(pages, 'pg_c', 'pg_a')).toEqual(['pg_c', 'pg_a', 'pg_b'])
    expect(droppedPageIds(pages, 'pg_b', 'pg_b')).toBeNull()
  })

  it('keeps the current page following the page that moved', () => {
    expect(indexAfterReorder(['pg_b', 'pg_a'], 'pg_a', 0)).toBe(1)
    expect(indexAfterReorder(['pg_b'], 'pg_gone', 4)).toBe(0)
  })

  it('says which engine read a page and what to review', () => {
    expect(ocrEngineLabel('apple-vision')).toBe('Apple Vision')
    expect(ocrEngineLabel('ollama:qwen2.5vl:7b')).toBe('Ollama qwen2.5vl:7b')
    expect(pageStatusText(page('pg_a', { ocrStatus: 'review', ocrEngine: 'apple-vision' }))).toEqual({ notice: reviewNoticeText, engine: 'Apple Vision' })
    expect(pageStatusText(page('pg_a', { ocrStatus: 'failed', ocrReason: 'Vision failed' })).notice).toBe('Vision failed')
    expect(pageStatusText(page('pg_a', { ocrStatus: 'pending', ocrReason: 'The speech helper exited with code 1.' })).notice).toBe('The speech helper exited with code 1.')
    expect(pageStatusText(page('pg_a', { ocrStatus: 'pending' })).notice).toBe('Reading the text…')
    expect(pageStatusText(page('pg_a', { ocrStatus: 'done', ocrEngine: 'apple-vision' })).notice).toBe('')
  })

  it('offers the Vision / Ollama toggle only when both engines ran, each at its newest run', () => {
    expect(pageRunChoices([run('apple-vision')], 'apple-vision')).toEqual([])
    const runs = [run('apple-vision'), run('ollama:qwen2.5vl:7b'), run('apple-vision')]
    expect(pageRunChoices(runs, 'apple-vision')).toEqual([
      { runIndex: 2, label: 'Vision', chosen: true },
      { runIndex: 1, label: 'Ollama', chosen: false },
    ])
  })
})
