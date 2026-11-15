import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import { isShortId } from './ids'
import type { NoteRecord, SourceRecord } from './types'
import { companionNoteIdForSource, mergeReclippedNote, planBrowserClipImport, replacedClipAssets } from './browserClipImport'

describe('planBrowserClipImport', () => {
  it('plans a source and linked note for a browser clip', async () => {
    const plan = await planBrowserClipImport({
      title: 'Example page',
      url: 'https://example.test/page',
      excerpt: 'Selected text',
      noteMarkdown: '',
      now: '2026-06-18T12:00:00.000Z',
      hash: async (value) => typeof value === 'string' ? 'markdown_hash_1234567890' : 'bytes_hash_1234567890',
    })

    expect(plan.source).toMatchObject({
      id: expect.stringMatching(/^source_example_test_[a-f0-9]{8}$/),
      name: 'Example page',
      uri: 'https://example.test/page',
      canonicalUri: 'https://example.test/page',
      contentHash: 'markdown_hash_1234567890',
      readableMarkdownPath: expect.stringMatching(/^assets\/source_example_test_[a-f0-9]{8}\/readable_markdown_has\.md$/),
    })
    expect(plan.note).toMatchObject({
      id: companionNoteIdForSource(plan.source.id),
      sourceId: plan.source.id,
      sourceQuoteText: 'Selected text',
      body: '# Example page\n\n[Source](https://example.test/page)\n\n> Selected text',
      people: [],
    })
    expect(plan.task).toBeUndefined()
    expect(plan.assets).toEqual([
      expect.objectContaining({
        relativePath: plan.source.readableMarkdownPath,
        content: '# Example page\n\n[Example page](https://example.test/page)\n\n> Selected text',
        encoding: 'utf8',
        commit: true,
      }),
    ])
  })

  it('plans a linked task and screenshot assets when provided', async () => {
    const plan = await planBrowserClipImport({
      title: 'Task clip',
      url: 'https://example.test/task',
      excerpt: 'Do this',
      noteMarkdown: 'Custom markdown',
      pageHtml: '<main>Custom</main>',
      screenshot: {
        full: { bytes: new Uint8Array([1, 2, 3]), extension: 'webp' },
        thumbnail: { bytes: new Uint8Array([4, 5]), extension: 'webp' },
      },
      task: {
        title: 'Follow up',
        ownerId: '',
        dueDate: '2026-06-19',
        urgent: true,
      },
      currentUserId: 'person_alex',
      now: '2026-06-18T12:00:00.000Z',
      createTaskId: () => 'task_saved',
      hash: async (value) => {
        if (typeof value === 'string' && value.startsWith('<!doctype html>')) return 'html_hash_abcdef'
        if (typeof value === 'string') return 'markdown_hash_abcdef'
        if (value.length === 3) return 'screenshot_hash_abcdef'
        return 'thumb_hash_abcdef'
      },
    })

    expect(plan.task).toMatchObject({
      id: 'task_saved',
      name: 'Follow up',
      status: 'new',
      assignees: ['person_alex'],
      dueDate: '2026-06-19',
      urgent: true,
      sourceId: plan.source.id,
      sourceQuoteText: 'Do this',
    })
    expect(plan.note).toMatchObject({
      body: 'Custom markdown',
      taskId: 'task_saved',
      sourceId: plan.source.id,
      people: ['person_alex'],
    })
    expect(plan.source).toMatchObject({
      readableHtmlPath: expect.stringContaining('/readable_html_hash_ab.html'),
      readableMarkdownPath: expect.stringContaining('/readable_markdown_has.md'),
      screenshotHash: 'screenshot_hash_abcdef',
      screenshotPath: expect.stringContaining('/screenshot_screenshot_h-task-clip.webp'),
      screenshotThumbPath: expect.stringContaining('/screenshot_thumb_hash_a-task-clip_thumb.webp'),
    })
    expect(plan.assets.map((asset) => asset.relativePath)).toEqual([
      plan.source.readableMarkdownPath,
      plan.source.readableHtmlPath,
      plan.source.screenshotPath,
      plan.source.screenshotThumbPath,
    ])
  })

  it('names screenshot assets by their real bytes when the declared extension disagrees', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const plan = await planBrowserClipImport({
      title: 'Shot',
      url: 'https://example.test/shot',
      now: '2026-06-18T12:00:00.000Z',
      screenshot: { full: { bytes: pngBytes, extension: 'webp' }, thumbnail: { bytes: pngBytes, extension: 'webp' } },
      hash: async () => 'hash_1234567890abcdef',
    })

    expect(plan.source.screenshotPath).toMatch(/-shot\.png$/)
    expect(plan.source.screenshotThumbPath).toMatch(/-shot_thumb\.png$/)
  })

  // F11: no made-up clip.local URL; the selection names the source and its content identifies it.
  it('a URL-less clip (a selection only) has an empty uri, is titled from the selection and is identified by its content', async () => {
    const clip = () => planBrowserClipImport({
      title: '',
      url: '',
      excerpt: '  Selected words from a page\nand a second line',
      now: '2026-06-18T12:00:00.000Z',
      hash: async () => 'abcdef0123456789abcdef',
    })
    const plan = await clip()
    expect(plan.source).toMatchObject({ name: 'Selected words from a page', uri: '', canonicalUri: '', id: 'source_clip_abcdef012345' })
    expect(JSON.stringify(plan)).not.toContain('clip.local')
    expect((await clip()).source.id).toBe(plan.source.id)
  })
})

// F7: a re-clip updates the one companion note and names the capture files it replaced.
describe('re-clipping a page', () => {
  const note = (fields: Partial<NoteRecord>): NoteRecord => (recordWithDefaults('note', { id: 'note_x', body: '', createdAt: '', updatedAt: '', pinned: false, archived: false, sequence: 0, people: [], ...fields }))

  it('names the companion note by its source, as a valid note id', () => {
    expect(companionNoteIdForSource('source_example_com_1234abcd')).toBe(companionNoteIdForSource('source_example_com_1234abcd'))
    expect(companionNoteIdForSource('source_example_com_1234abcd')).not.toBe(companionNoteIdForSource('source_example_com_1234abce'))
    expect(isShortId(companionNoteIdForSource('source_clip_abcdef012345'), 'note')).toBe(true)
  })

  it.each([
    ['appends a new clip text under a dated heading', note({ body: 'My notes\n' }), note({ body: 'New text', updatedAt: '2026-07-05T12:00:00.000Z' }), 'My notes\n\n## Clipped again 2026-07-05\n\nNew text\n'],
    ['leaves a note that already shows the clip text', note({ body: '# Page\n\nNew text\n\nmine' }), note({ body: 'New text' }), null],
  ])('%s', (_name, existing, clipped, body) => {
    expect(mergeReclippedNote(existing, clipped)?.body ?? null).toBe(body)
  })

  it('links a new task only when the note has none', () => {
    expect(mergeReclippedNote(note({ body: 'a' }), note({ body: 'a', taskId: 'task_new' }))?.taskId).toBe('task_new')
    expect(mergeReclippedNote(note({ body: 'a', taskId: 'task_old' }), note({ body: 'a', taskId: 'task_new' }))).toBeNull()
  })

  it('lists only replaced files in the source folder under the clip naming', () => {
    const root = 'assets/source_s'
    const old = {
      id: 'source_s',
      readableMarkdownPath: `${root}/readable_aaaaaaaaaaaa.md`,
      readableHtmlPath: `${root}/readable_bbbbbbbbbbbb.html`,
      screenshotPath: 'elsewhere/screenshot_cccccccccccc-page.png',
      screenshotThumbPath: `${root}/my-thumb.webp`,
    } as SourceRecord
    const merged = { ...old, readableMarkdownPath: `${root}/readable_dddddddddddd.md`, screenshotPath: 'x', screenshotThumbPath: 'y' } as SourceRecord
    expect(replacedClipAssets(old, merged)).toEqual([{ path: `${root}/readable_aaaaaaaaaaaa.md`, hashPart: 'aaaaaaaaaaaa', binary: false }])
  })
})
