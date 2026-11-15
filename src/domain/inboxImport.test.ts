import { describe, expect, it } from 'vitest'
import { inboxImportLines, inboxObjectsFromImport, quickEntryMentions, quickEntryTitleRange, suggestedInboxImportKind } from './inboxImport'
import { inboxProjectId } from './inboxProject'
import { at } from '../test/at';

describe('inboxImport', () => {
  it('normalizes pasted task lines', () => {
    expect(inboxImportLines(' - Call Sam\n2. Ship draft\n\n* Review').map((line) => line.text)).toEqual(['Call Sam', 'Ship draft', 'Review'])
  })

  it('strips checklist markers with the editor parser, and [x]/[X] makes a done task (TIN4)', () => {
    expect(inboxImportLines('- [ ] a\n- [x] b\n* [X] c\n1. [ ] d\n[ ] e')).toEqual([
      { text: 'a', done: false },
      { text: 'b', done: true },
      { text: 'c', done: true },
      { text: 'd', done: false },
      { text: '[ ] e', done: false },
    ])
    const tasks = inboxObjectsFromImport({ kind: 'task-list', text: '- [ ] a\n- [x] b' })
      .flatMap((entry) => (entry.kind === 'task' ? [entry.object] : []))
    expect(tasks.map((task) => [task.name, task.status, Boolean(task.completedAt)])).toEqual([['a', 'new', false], ['b', 'done', true]])
    const single = at(inboxObjectsFromImport({ kind: 'task', text: '- [x] Call the bank' }), 0)
    expect(single.kind === 'task' ? [single.object.name, single.object.status] : null).toEqual(['Call the bank', 'done'])
  })

  it('keeps later lines as a note on the task and reads the date and urgency out of the title', () => {
    const today = new Date(2026, 9, 27)
    const objects = inboxObjectsFromImport({ kind: 'task', text: 'Fix the login asap tomorrow\nBring the card', today })
    const task = objects.find((entry) => entry.kind === 'task')
    const note = objects.find((entry) => entry.kind === 'note')
    if (task?.kind !== 'task' || note?.kind !== 'note') throw new Error('Expected a task and its note')
    expect(task.object.name).toBe('Fix the login')
    expect(task.object.urgent).toBe(true)
    expect(task.object.dueDate).toBe('2026-10-28')
    expect(note.object.taskId).toBe(task.object.id)
    expect(note.object.body).toBe('Bring the card')
    expect(note.object.projectId).toBe(task.object.projectId)
  })

  it('keeps a removed chip\'s words as text, and a possessive is never a date', () => {
    const today = new Date(2026, 9, 27)
    const [kept] = inboxObjectsFromImport({ kind: 'task', text: 'Fill urgent care form Friday', ignoredTokens: ['urgency:urgent', 'date:friday'], today })
    expect(kept?.kind === 'task' && kept.object).toMatchObject({ name: 'Fill urgent care form Friday', urgent: false })
    expect(kept?.kind === 'task' && kept.object.dueDate).toBeFalsy()
    const [possessive] = inboxObjectsFromImport({ kind: 'task', text: "Call Friday's supplier", today })
    expect(possessive?.kind === 'task' && possessive.object.name).toBe("Call Friday's supplier")
    expect(possessive?.kind === 'task' && possessive.object.dueDate).toBeFalsy()
  })

  it('finds the line that becomes the title: the first non-blank one, as typed', () => {
    expect(quickEntryTitleRange('Call @Ava\nBring the card')).toEqual({ start: 0, text: 'Call @Ava' })
    expect(quickEntryTitleRange('\n  \n- Call @Ava\nmore')).toEqual({ start: 4, text: '- Call @Ava' })
    expect(quickEntryTitleRange('')).toEqual({ start: 0, text: '' })
  })

  it('adds the people picked from the popup to the task the first line makes', () => {
    const [task] = inboxObjectsFromImport({ kind: 'task', text: 'Call about it', assignees: ['person_ava'], people: new Map([['Bea', 'person_bea']]) })
    expect(task?.kind === 'task' && task.object.assignees).toEqual(['person_ava'])
  })

  it('assigns an @name only when it resolved to one person, and cuts only that name', () => {
    const today = new Date(2026, 9, 27)
    expect(quickEntryMentions({ kind: 'task-list', text: 'Call @Ava\nMail @Bea and @Ava', today })).toEqual(['Ava', 'Bea'])
    expect(quickEntryMentions({ kind: 'note', text: 'Call @Ava', today })).toEqual([])
    const [task] = inboxObjectsFromImport({ kind: 'task', text: 'Call @Ava and @Bea', people: new Map([['Ava', 'person_ava']]), today })
    expect(task?.kind === 'task' && task.object).toMatchObject({ name: 'Call and @Bea', assignees: ['person_ava'] })
  })

  it('moves #tags out of the title into the task\'s tags, in lower case', () => {
    const [task] = inboxObjectsFromImport({ kind: 'task', text: 'Buy milk #Shop #home', today: new Date(2026, 9, 27) })
    expect(task?.kind === 'task' && task.object).toMatchObject({ name: 'Buy milk', tags: ['shop', 'home'] })
  })

  it('reads every line of a task list', () => {
    const today = new Date(2026, 9, 27)
    const objects = inboxObjectsFromImport({ kind: 'task-list', text: 'Alpha tomorrow\nBeta !', today })
    expect(objects.map((entry) => entry.kind === 'task' && [entry.object.name, entry.object.dueDate ?? '', Boolean(entry.object.urgent)])).toEqual([
      ['Alpha', '2026-10-28', false],
      ['Beta', '', true],
    ])
  })

  it('keeps a line that is only a date as its title', () => {
    const [task] = inboxObjectsFromImport({ kind: 'task', text: 'tomorrow', today: new Date(2026, 9, 27) })
    expect(task?.kind === 'task' && task.object).toMatchObject({ name: 'tomorrow', dueDate: '2026-10-28' })
  })

  it('suggests task-list only for multi-line text without images', () => {
    expect(suggestedInboxImportKind('One thing')).toBe('note')
    expect(suggestedInboxImportKind('One\nTwo')).toBe('task-list')
    expect(suggestedInboxImportKind('One\nTwo', 'data:image/png;base64,YWJj')).toBe('note')
  })

  it('creates Inbox-backed task records from plain-text lists', () => {
    const objects = inboxObjectsFromImport({ kind: 'task-list', text: 'Alpha\nBeta' })

    expect(objects).toHaveLength(2)
    expect(objects.map((item) => item.kind)).toEqual(['task', 'task'])
    const tasks = objects.filter((item): item is Extract<(typeof objects)[number], { kind: 'task' }> => item.kind === 'task')
    expect(tasks.map((item) => item.object.name)).toEqual(['Alpha', 'Beta'])
    expect(tasks.map((item) => item.object.projectId)).toEqual([inboxProjectId, inboxProjectId])
  })

  it('names an image clipping by its real bytes when the data URL label disagrees', () => {
    const entry = at(inboxObjectsFromImport({ kind: 'note', text: 'Clip', imageDataUrl: 'data:image/png;base64,/9j/4AAQSkZJRg==' }), 0)
    if (entry.kind !== 'note') throw new Error('Expected note import')
    expect(entry.object.body).toContain('![Image clipping](image-clipping.jpg)')
    expect(entry.assets?.[0]?.markdownPath).toBe('image-clipping.jpg')
  })

  it('creates Inbox-backed notes and embeds image clippings when provided', () => {
    const entry = at(inboxObjectsFromImport({ kind: 'note', text: 'Source text', imageDataUrl: 'data:image/png;base64,YWJj' }), 0)

    expect(entry.kind).toBe('note')
    if (entry.kind !== 'note') throw new Error('Expected note import')
    expect(entry.object.projectId).toBe(inboxProjectId)
    expect(entry.object.body).toContain('Source text')
    expect(entry.object.body).toContain('![Image clipping](image-clipping.png)')
    expect(entry.assets).toEqual([
      {
        vaultRelativePath: `note/assets/${entry.object.id}/image-clipping.png`,
        markdownPath: 'image-clipping.png',
        bytes: new Uint8Array([97, 98, 99]),
        link: 'image',
        label: 'Image clipping',
      },
    ])
  })

  it('takes no shared files: a file is a source the caller saves, never a note asset', () => {
    const files = [{ name: 'Plan.pdf', mimeType: 'application/pdf', bytes: new Uint8Array([3]) }]
    // `files` is not part of the input; a capture of only files is empty here (AppOverlays saves them as sources).
    expect(inboxObjectsFromImport({ kind: 'note', text: '', ...{ files } })).toEqual([])
    const entry = at(inboxObjectsFromImport({ kind: 'note', text: 'Shared', ...{ files } }), 0)
    if (entry?.kind !== 'note') throw new Error('Expected note import')
    expect(entry.assets).toBeUndefined()
    expect(entry.object.body).toBe('Shared')
  })
})
