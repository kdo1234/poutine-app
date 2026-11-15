import { describe, expect, it, vi } from 'vitest'
import { readModelListLoadingLabel } from './readModelListRows'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'
import { fakeReadModelView } from '../test/readModelTestClient'
import { portableSharedNote, shareNoteText } from './noteShare'
import { formatLocalDate } from '../domain/dateDisplay'

describe('shareNoteText (X14)', () => {
  it('copies when there is no share sheet and says so', async () => {
    const writeText = vi.fn(async () => undefined)
    const onCopied = vi.fn()
    const onFailed = vi.fn()
    await shareNoteText({ title: 'Note', text: 'Hello', writeText, onCopied, onFailed })
    expect(writeText).toHaveBeenCalledWith('Hello')
    expect(onCopied).toHaveBeenCalledOnce()
    expect(onFailed).not.toHaveBeenCalled()
  })

  it('treats cancelling the share sheet as not a failure', async () => {
    const onFailed = vi.fn()
    const abort = new Error('cancelled')
    abort.name = 'AbortError'
    await shareNoteText({
      title: 'Note',
      text: 'Hello',
      share: async () => { throw abort },
      onCopied: vi.fn(),
      onFailed,
    })
    expect(onFailed).not.toHaveBeenCalled()
  })

  it('reports a share that failed for another reason', async () => {
    const onFailed = vi.fn()
    await shareNoteText({
      title: 'Note',
      text: 'Hello',
      share: async () => { throw new Error('offline') },
      onCopied: vi.fn(),
      onFailed,
    })
    expect(onFailed).toHaveBeenCalledOnce()
  })
})

describe('portableSharedNote (NF14)', () => {
  it('sends live titles and the queried table, not the view YAML', () => {
    let query: { filters?: { today?: string; currentUserId?: string }; page?: { limit: number } } | undefined
    const readModel = fakeReadModelView({
      listRows: ({ input }) => {
        query = input as typeof query
        return {
          rows: [{ id: 'task_abc', name: 'Live plan', dueDate: '2026-07-10' }],
          totalCount: 2,
          page: { limit: 50, offset: 0 },
        } as never
      },
    })
    const text = portableSharedNote({
      body: 'See [Old](poutine://object/task_abc)\n\n```poutine-view\nkind: task\ncolumns: [name, dueDate]\n```\n',
      titleForId: (id) => id === 'task_abc' ? 'Live plan' : undefined,
      readModel,
      today: '2026-07-10',
      currentUserId: 'person_me',
    })
    expect(query?.filters?.today).toBe('2026-07-10')
    expect(query?.filters?.currentUserId).toBe('person_me')
    expect(query?.page?.limit).toBe(50)
    expect(text).toBe([
      'See Live plan',
      '',
      '| Name | Due date |',
      '| --- | --- |',
      `| Live plan | ${formatLocalDate('2026-07-10')} |`,
      '1 of 2 tasks',
      '',
    ].join('\n'))
    expect(text).not.toContain('poutine://')
    expect(text).not.toContain('poutine-view')
  })

  it('does not send view YAML when the read model is down', () => {
    const text = portableSharedNote({
      body: '```poutine-view\nkind: task\ncolumns: [name]\n```\n',
      readModel: null,
      today: '2026-07-10',
    })
    expect(text).toBe(`${readModelUnavailableMessage}\n`)
    expect(text).not.toContain('poutine-view')
    expect(text).not.toContain('kind:')
  })

  it('uses the list loading label while the view query has not answered', () => {
    expect(readModelListLoadingLabel).toBe('Loading…')
    const text = portableSharedNote({
      body: '```poutine-view\nkind: task\ncolumns: [name]\n```\n',
      readModel: fakeReadModelView({}),
      today: '2026-07-10',
    })
    expect(text).toContain(readModelListLoadingLabel)
    expect(text).not.toContain('poutine-view')
    expect(text).not.toContain('No matching')
  })
})
