import { describe, expect, it } from 'vitest'
import {
  choosePageRun,
  failSourcePage,
  joinPageTexts,
  newSourcePageId,
  pagesExtractionStatus,
  parseOcrRuns,
  pendingSourcePage,
  removeSourcePage,
  reorderSourcePages,
  serializeOcrRuns,
  sourcePagePaths,
} from './sourcePages'
import type { OcrRun, PageOcrStatus } from './ocrTypes'
import type { SourcePage } from './types'

const at = '2026-11-12T10:00:00.000Z'
const page = (id: string, ocrStatus: PageOcrStatus = 'pending'): SourcePage => ({ id, width: 10, height: 20, ocrStatus })
const run = (text: string, markdown = text): OcrRun => ({ engine: 'apple-vision', text, markdown, blocks: [], at })

describe('source pages', () => {
  it('derives every page file from the page id under the source asset folder', () => {
    const id = newSourcePageId()
    expect(id).toMatch(/^pg_[a-z0-9]{10}$/u)
    expect(sourcePagePaths('source_abc12345', 'pg_x1y2z3')).toEqual({
      image: 'assets/source_abc12345/pg_x1y2z3.jpg',
      text: 'assets/source_abc12345/pg_x1y2z3.md',
      runs: 'assets/source_abc12345/pg_x1y2z3.ocr.json',
    })
    expect(() => sourcePagePaths('source_abc12345', 'pg_../x')).toThrow('not a page id')
  })

  it('joins page texts: one page plain, more under Page headings, empty pages left out', () => {
    expect(joinPageTexts(['  Only page \n'])).toBe('Only page')
    expect(joinPageTexts(['First', '', 'Third'])).toBe('## Page 1\n\nFirst\n\n## Page 3\n\nThird')
  })

  it.each([
    [['done', 'empty', 'review'], 'extracted'],
    [['done', 'pending'], 'partial'],
    [['done', 'failed'], 'partial'],
    [['failed', 'failed'], 'failed'],
    [['pending'], 'partial'],
  ] as const)('summarises %j as %s', (statuses, expected) => {
    expect(pagesExtractionStatus(statuses.map((status, index) => page(`pg_p${index}aa`, status))).status).toBe(expected)
  })

  it('removes and reorders pages; an order must name every page once', () => {
    const pages = [page('pg_aaaa'), page('pg_bbbb'), page('pg_cccc')]
    expect(removeSourcePage(pages, 'pg_bbbb').map((entry) => entry.id)).toEqual(['pg_aaaa', 'pg_cccc'])
    expect(reorderSourcePages(pages, ['pg_cccc', 'pg_aaaa', 'pg_bbbb']).map((entry) => entry.id)).toEqual(['pg_cccc', 'pg_aaaa', 'pg_bbbb'])
    expect(() => reorderSourcePages(pages, ['pg_cccc', 'pg_aaaa'])).toThrow('every page')
    expect(() => reorderSourcePages(pages, ['pg_cccc', 'pg_cccc', 'pg_aaaa'])).toThrow('every page')
  })

  it('chooses a run: its engine and done, or empty when it read nothing; a failure keeps the reason', () => {
    const failed = failSourcePage(pendingSourcePage('pg_aaaa', { width: 10, height: 20 }), 'Vision timed out.', at)
    expect(failed).toMatchObject({ ocrStatus: 'failed', ocrReason: 'Vision timed out.', ocrAt: at })
    expect(choosePageRun(failed, run('Hello'), at)).toEqual({ id: 'pg_aaaa', width: 10, height: 20, ocrStatus: 'done', ocrEngine: 'apple-vision', ocrAt: at })
    expect(choosePageRun(failed, run('  '), at).ocrStatus).toBe('empty')
  })

  it('reads back the runs file it writes and refuses another shape', () => {
    const file = { runs: [run('a'), { ...run('b'), engine: 'ollama:qwen2.5vl:7b' as const, model: 'qwen2.5vl:7b' }] }
    expect(parseOcrRuns(serializeOcrRuns(file))).toEqual(file)
    expect(() => parseOcrRuns('{"runs":[{"text":1}]}')).toThrow('not a list of runs')
  })

  it('refuses a runs file over the size cap before parsing it', () => {
    const huge = serializeOcrRuns({ runs: [{ ...run('a'), text: 'x'.repeat(17_000_000) }] })
    expect(() => parseOcrRuns(huge)).toThrow(/too large/u)
  })
})
