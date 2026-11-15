import { describe, expect, it, vi } from 'vitest'
import { createTestVault, seededNote, seededPerson, seededTask } from '../test/testVaultFactory'
import { objectReferenceMarkdown } from '../domain/objectReferenceLinks'
import { createObjectLinkSearch, rankObjectLinkRows } from './objectLinkSearch'
import { fakeReadModelView, testReadModelView } from '../test/readModelTestClient'
import { at } from '../test/at';

function row(id: string, title: string) {
  return { kind: 'task' as const, id, title, updatedAt: '', path: '', meta: '' }
}

describe('rankObjectLinkRows', () => {
  it('ranks exact, prefix and word-prefix title matches above other matches, keeping recency within a tier', () => {
    const rows = [
      row('task_body', 'Groceries'), // matched on body text only
      row('task_inner', 'Unplanned work'),
      row('task_word', 'Quarterly plan review'),
      row('task_prefix_new', 'Planning notes'),
      row('task_exact', 'Plan'),
      row('task_prefix_old', 'Plan B'),
    ]

    expect(rankObjectLinkRows(rows, 'plan').map((entry) => entry.id)).toEqual([
      'task_exact',
      'task_prefix_new',
      'task_prefix_old',
      'task_word',
      'task_inner',
      'task_body',
    ])
  })
})

describe('createObjectLinkSearch', () => {
  it('searches the whole read model (not the first 100 per kind), ranked, without archived objects', async () => {
    const people = Array.from({ length: 120 }, (_, index) => seededPerson({
      id: `person_${String(index).padStart(8, '0')}`,
      firstName: `Aaron${String(index).padStart(3, '0')}`,
      lastName: 'Filler',
    }))
    const vault = createTestVault({
      objects: [
        ...people.map((object) => ({ kind: 'person' as const, object })),
        { kind: 'person', object: seededPerson({ id: 'person_zzzzzzzz', firstName: 'Zelda', lastName: 'Zulu' }) },
        { kind: 'task', object: seededTask({ id: 'task_zeldaold', name: 'Call Zelda about invoices', archived: true }) },
        { kind: 'note', object: seededNote({ id: 'note_zeldanot', body: 'Met with zelda today' }) },
      ],
    })
    vault.installElectronApi()
    const { index } = await vault.rebuildIndex()

    const results = createObjectLinkSearch(testReadModelView(index))('zelda', 8)

    expect(results[0]).toEqual(expect.objectContaining({ kind: 'person', id: 'person_zzzzzzzz', title: 'Zelda Zulu', exists: true }))
    expect(results.map((result) => result.id)).toContain('note_zeldanot')
    expect(results.map((result) => result.id)).not.toContain('task_zeldaold')
  })

  it('never returns the excluded id, through the read-model query, while other notes still match (50b)', async () => {
    const vault = createTestVault({
      objects: [
        { kind: 'note', object: seededNote({ id: 'note_editing01', body: 'Garden [[plan' }) },
        { kind: 'note', object: seededNote({ id: 'note_otherone1', body: 'Garden plan for spring' }) },
      ],
    })
    vault.installElectronApi()
    const { index } = await vault.rebuildIndex()
    const search = createObjectLinkSearch(testReadModelView(index))

    expect(search('garden', 8).map((result) => result.id).sort()).toEqual(['note_editing01', 'note_otherone1'])
    expect(search('garden', 8, 'note_editing01').map((result) => result.id)).toEqual(['note_otherone1'])
    const recent = search('', 8, 'note_editing01').map((result) => result.id)
    expect(recent).toContain('note_otherone1')
    expect(recent).not.toContain('note_editing01')
  })

  it('titles a note by its first line, so the inserted link is a real one-line link (Wave 7)', async () => {
    // Before: the note row's title was its whole body ("# Garden plan\n\nRaised beds…"), so
    // choosing it from `[[` inserted an escaped multi-line "\[# Garden plan … ]\(poutine://…)"
    // as plain text instead of a link, and a heading-first note never ranked as a title match.
    const vault = createTestVault({
      objects: [
        { kind: 'note', object: seededNote({ id: 'note_gardenpln', body: '# Garden plan\n\nRaised beds along the south fence.' }) },
        { kind: 'note', object: seededNote({ id: 'note_mentions', body: 'Talked about the garden plan with Riley' }) },
      ],
    })
    vault.installElectronApi()
    const { index } = await vault.rebuildIndex()

    const results = createObjectLinkSearch(testReadModelView(index))('garden plan', 8)

    expect(results[0]).toEqual(expect.objectContaining({ kind: 'note', id: 'note_gardenpln', title: 'Garden plan' }))
    expect(objectReferenceMarkdown(at(results, 0))).toBe('[Garden plan](poutine://object/note_gardenpln)')
  })

  it('memoizes results per index instance and query', () => {
    const queryGlobalSearchRows = vi.fn(() => [row('task_1', 'Plan')])
    const view = fakeReadModelView({ globalSearchRows: queryGlobalSearchRows })
    const search = createObjectLinkSearch(view)

    search('plan', 8)
    search('plan', 8)
    expect(queryGlobalSearchRows).toHaveBeenCalledTimes(1)

    search('pla', 8)
    expect(queryGlobalSearchRows).toHaveBeenCalledTimes(2)

    createObjectLinkSearch(view)('plan', 8)
    expect(queryGlobalSearchRows).toHaveBeenCalledTimes(3)
  })

  it('returns no results without a read model or when the query throws', () => {
    expect(createObjectLinkSearch(null)('plan', 8)).toEqual([])
    const throwing = createObjectLinkSearch(fakeReadModelView({ globalSearchRows: () => { throw new Error('bad fts') } }))
    expect(throwing('plan', 8)).toEqual([])
    expect(throwing.unavailable?.()).toBe(true)
  })

  it.each([
    ['not arrived', { status: 'loading' as const }],
    // useReadModelView stands the previous question's rows in while a changed question loads:
    // they are not this query's answer (B7: a fast Enter in the [[ picker picked one of them).
    ['a placeholder', { status: 'success' as const, isFetching: true, isPlaceholder: true, data: [{ kind: 'note', id: 'note_launch', title: 'Launch checklist', path: '' }] }],
  ])('reports a search whose answer has %s as loading, not as no matches or as rows', (_name, state) => {
    const loadingView = {
      scope: 'vault_test',
      read: () => undefined,
      state: () => state,
      withScope() { return this },
    } as unknown as Parameters<typeof createObjectLinkSearch>[0]
    const search = createObjectLinkSearch(loadingView)
    expect(search('plan', 8)).toEqual([])
    expect(search.loading?.()).toBe(true)
    expect(search.unavailable?.()).toBe(false)
    const answered = createObjectLinkSearch(fakeReadModelView({ globalSearchRows: () => [] }))
    answered('plan', 8)
    expect(answered.loading?.()).toBe(false)
  })
})
