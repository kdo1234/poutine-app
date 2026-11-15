import { describe, expect, it, vi } from 'vitest'
import linkTextVectors from '../../shared/contracts/links/markdown-link-text.json' with { type: 'json' }
import {
  hasObjectReferenceDragData,
  kindFromObjectReferenceId,
  linkBareObjectIds,
  markdownForDroppedObject,
  markdownLinkScanWork,
  markdownLinkSpans,
  objectReferenceLinkLines,
  objectReferenceDragMime,
  objectReferenceIdFromUrl,
  objectReferenceMarkdown,
  objectReferencePayloadFromDrag,
  objectReferenceTargetFromUrl,
  objectReferenceUrl,
  setObjectReferenceDragData,
  objectLinkFromPastedText,
  objectLinkPreviewLabel,
  toPortableMarkdown,
} from './objectReferenceLinks'

describe('object reference markdown links', () => {
  it('creates poutine object links with readable titles', () => {
    expect(objectReferenceMarkdown({ id: 'task_abc123xy', kind: 'task', title: 'Review [launch] plan' }))
      .toBe('[Review \\[launch\\] plan](poutine://object/task_abc123xy)')
    expect(objectReferenceMarkdown({ id: 'task_abc123xy', kind: 'task', title: '   ' }))
      .toBe('[task\\_abc123xy](poutine://object/task_abc123xy)')
    expect(objectReferenceUrl('project_launch_plan')).toBe('poutine://object/project_launch_plan')
    const copied = objectReferenceUrl('project_launch_plan', 'vault_a b')
    expect(copied).toBe('poutine://object/project_launch_plan?vault=vault_a%20b')
    expect(objectReferenceTargetFromUrl(copied)).toEqual({ id: 'project_launch_plan', vaultId: 'vault_a b' })
  })

  it('round-trips object drag data', () => {
    const values = new Map<string, string>()
    const dataTransfer = {
      setData: vi.fn((format: string, value: string) => values.set(format, value)),
      getData: vi.fn((format: string) => values.get(format) ?? ''),
    }

    setObjectReferenceDragData(dataTransfer, { id: 'person_alex_b', kind: 'person', title: 'Alex B' })

    expect(values.get(objectReferenceDragMime)).toContain('person_alex_b')
    expect(values.get('text/plain')).toBe('[Alex B](poutine://object/person_alex_b)')
    expect(objectReferencePayloadFromDrag(dataTransfer)).toEqual({ id: 'person_alex_b', kind: 'person', title: 'Alex B' })
  })

  it('recovers object references from URI drag data and rejects malformed payloads', () => {
    const uriOnly = {
      types: ['text/uri-list'],
      getData: vi.fn((format: string) => format === 'text/uri-list' ? 'poutine://object/project%5Flaunch' : ''),
    }
    expect(objectReferencePayloadFromDrag(uriOnly)).toEqual({
      id: 'project_launch',
      kind: 'project',
      title: 'project_launch',
    })
    expect(hasObjectReferenceDragData(uriOnly)).toBe(true)

    const invalidPayload = {
      types: [objectReferenceDragMime],
      getData: vi.fn((format: string) => format === objectReferenceDragMime ? '{"id":' : ''),
    }
    expect(objectReferencePayloadFromDrag(invalidPayload)).toBeNull()
    expect(hasObjectReferenceDragData(invalidPayload)).toBe(true)
    expect(objectReferenceIdFromUrl('poutine://object/%E0%A4%A')).toBe('')
    // Y14: an id that is not a valid object id is no reference at all.
    expect(objectReferenceIdFromUrl('poutine://object/project_launch%20plan')).toBe('')
  })

  it('turns a pasted object link or id into a titled link and leaves ordinary text', () => {
    const titleForId = (id: string) => id === 'task_abc123xy' ? 'Review launch plan' : id
    expect(objectLinkFromPastedText('poutine://object/task_abc123xy', titleForId)).toEqual({
      id: 'task_abc123xy',
      kind: 'task',
      title: 'Review launch plan',
    })
    expect(objectLinkFromPastedText('  task_abc123xy  ', titleForId)).toEqual({
      id: 'task_abc123xy',
      kind: 'task',
      title: 'Review launch plan',
    })
    expect(objectLinkFromPastedText('[Written](poutine://object/task_abc123xy)', () => 'task_abc123xy')).toEqual({
      id: 'task_abc123xy',
      kind: 'task',
      title: 'Written',
    })
    expect(objectLinkFromPastedText('see task_abc123xy today', titleForId)).toBeNull()
    expect(objectLinkFromPastedText('https://example.com/task_abc123xy', titleForId)).toBeNull()
    expect(objectLinkFromPastedText('[Docs](https://example.com)', titleForId)).toBeNull()
    expect(objectLinkFromPastedText('task_abc123xy\nmore', titleForId)).toBeNull()
  })

  it('inserts a task dropped on a checklist as a linked task line', () => {
    const task = { id: 'task_abc123xy', kind: 'task' as const, title: 'Review launch plan' }
    expect(markdownForDroppedObject(task, true)).toBe('\n\n- [ ] [Review launch plan](poutine://object/task_abc123xy)\n\n')
    expect(markdownForDroppedObject(task, false)).toBe(' [Review launch plan](poutine://object/task_abc123xy) ')
    expect(markdownForDroppedObject({ id: 'note_abc123xy', kind: 'note', title: 'Notes' }, true))
      .toBe(' [Notes](poutine://object/note_abc123xy) ')
  })

  it('infers object kinds from ids for dropped object references', () => {
    expect(kindFromObjectReferenceId('person_susie')).toBe('person')
    expect(kindFromObjectReferenceId('project_security')).toBe('project')
    expect(kindFromObjectReferenceId('note_00000001')).toBe('note')
    expect(kindFromObjectReferenceId('transcript_260525_1000')).toBe('transcript')
    expect(kindFromObjectReferenceId('task_00000001')).toBe('task')
    expect(kindFromObjectReferenceId('weird_id')).toBeNull()
    expect(kindFromObjectReferenceId('proj_sample_old')).toBeNull()
    expect(kindFromObjectReferenceId('doc_contract')).toBeNull()
  })

  it('matches the shared link-text corpus and reads the label back', () => {
    for (const vector of linkTextVectors.cases) {
      const kind = kindFromObjectReferenceId(vector.id)
      expect(kind).not.toBeNull()
      expect(objectReferenceMarkdown({ id: vector.id, kind: kind ?? 'task', title: vector.title })).toBe(vector.markdown)
      const span = markdownLinkSpans(vector.markdown)[0]
      expect(span?.text).toBe(vector.title)
      expect(objectReferenceIdFromUrl(span?.href ?? '')).toBe(vector.id)
    }
  })

  it('exports object links as live titles and leaves no object address', () => {
    const body = '[Plan \\[v2\\]](poutine://object/task_abc) and [site](https://example.com/a) and [bad](javascript:alert) and see poutine://object/note_a'
    const text = toPortableMarkdown(body, (id) => id === 'task_abc' ? 'Live plan' : undefined)
    expect(text).toBe('Live plan and https://example.com/a and bad and see note_a')
    expect(text).not.toContain('poutine://')
  })

  it('previews an object link as its title, never the poutine address', () => {
    const href = 'poutine://object/task_abc123xy'
    expect(objectLinkPreviewLabel(href, 'Old name', () => 'Live plan')).toBe('Live plan')
    expect(objectLinkPreviewLabel(href, 'Old name', () => 'task_abc123xy')).toBe('Old name')
    expect(objectLinkPreviewLabel(href, 'Old name')).toBe('Old name')
    expect(objectLinkPreviewLabel(href, href)).toBe('task_abc123xy')
    expect(objectLinkPreviewLabel(href, 'Old name', () => 'Missing')).toBe('Missing')
    expect(objectLinkPreviewLabel('https://example.com', 'Example')).toBe('https://example.com')
    expect(objectLinkPreviewLabel(href, 'Old name', () => 'Live plan')).not.toContain('poutine://')
  })

  it('links a bare id outside code, urls and an existing link, and skips one the vault lacks', () => {
    const linked = linkBareObjectIds('See task_abc, `task_abc`, https://example.com/task_abc and [Plan \\[v2\\]](poutine://object/note_a).\n```\ntask_abc\n```')
    expect(linked).toContain('[task\\_abc](poutine://object/task_abc)')
    expect(linked).toContain('`task_abc`')
    expect(linked).toContain('https://example.com/task_abc')
    expect(linked).toContain('```\ntask_abc\n```')
    expect(linked.match(/poutine:\/\/object\//g)).toHaveLength(2)
    expect(linkBareObjectIds('See task_list soon', () => false)).toBe('See task_list soon')
    expect(() => linkBareObjectIds('[x](poutine://object/%E0%A4%A)')).not.toThrow()
  })
})

describe('markdownLinkSpans work bound (SEC-R4)', () => {
  const stepsFor = (markdown: string) => {
    markdownLinkScanWork.steps = 0
    markdownLinkSpans(markdown)
    return markdownLinkScanWork.steps
  }

  it('scans an 80k unclosed [ input in a bounded number of steps', () => {
    expect(stepsFor('['.repeat(80_000))).toBeLessThanOrEqual(2 * 80_000)
  })

  it('stays linear for nested labels, repeated unfinished hrefs and unclosed titles', () => {
    const n = 20_000
    for (const unit of ['[', '[a](', '[a](b ', '[a](b "']) {
      expect(stepsFor(unit.repeat(n))).toBeLessThanOrEqual(8 * unit.length * n)
    }
    expect(stepsFor(`${'['.repeat(n)}x]`)).toBeLessThanOrEqual(8 * n)
  })

  it('still finds links after the guarded cases', () => {
    expect(markdownLinkSpans('[[a](b) [c](d "t")').map((span) => span.href)).toEqual(['b', 'd'])
  })
})

describe('object link lines against a count from the start (R1)', () => {
  const link = (label: string, id: string) => `[${label}](${objectReferenceUrl(id)})`
  /** What the quadratic version did: the newlines before each link, and the links to its id before it. */
  function countedFromStart(markdown: string) {
    const seen = new Map<string, number>()
    const found: Array<{ id: string; line: number; occurrence: number }> = []
    for (const span of markdownLinkSpans(markdown)) {
      const id = objectReferenceIdFromUrl(span.href)
      if (!id) continue
      const occurrence = seen.get(id) ?? 0
      seen.set(id, occurrence + 1)
      found.push({ id, line: markdown.slice(0, span.start).split('\n').length - 1, occurrence })
    }
    return found
  }

  it('lines and occurrences are the same as counted from the start, across CRLF and repeated ids', () => {
    const body = `\none ${link('a', 'task_aaaaaaaa')}\r\n\r\ntwo ${link('b', 'task_bbbbbbbb')} ${link('a', 'task_aaaaaaaa')}\r\n\n${link('a', 'task_aaaaaaaa')}\n- ${link('c', 'note_cccccccc')}`
    const lines = objectReferenceLinkLines(body)
    expect(lines).toEqual(countedFromStart(body))
    expect(lines.map((item) => item.line)).toEqual([1, 3, 3, 5, 6])
    expect(lines.filter((item) => item.id === 'task_aaaaaaaa').map((item) => item.occurrence)).toEqual([0, 1, 2])
  })

  it('spans out of document order still get the right line', () => {
    // A link inside another link's label: the outer span starts before the inner one but may be reported after it.
    const body = `first\nsecond [x ${link('inner', 'task_aaaaaaaa')} y](${objectReferenceUrl('task_bbbbbbbb')})\nthird ${link('z', 'task_cccccccc')}`
    const lines = objectReferenceLinkLines(body)
    expect(lines).toEqual(countedFromStart(body))
    expect(lines.length).toBeGreaterThan(1)
  })
})
