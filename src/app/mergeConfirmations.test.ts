// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const confirmDestructiveChoice = vi.fn(async (_request: { title: string; message: string; choices: string[]; defaultChoice?: number; cancelTitle?: string }) => 0 as number | null)
vi.mock('../platform/confirmDestructive', () => ({ confirmDestructiveChoice }))

const { confirmNoteMerge, confirmPersonMerge, confirmTaskMerge } = await import('./mergeConfirmations')

beforeEach(() => {
  confirmDestructiveChoice.mockReset()
  confirmDestructiveChoice.mockResolvedValue(0)
})

const notes = [
  { id: 'note_b', body: 'Beta\nrest' },
  { id: 'note_a', body: 'Alpha' },
]

describe('merge confirmations', () => {
  it('names notes by title, never by id, and says the merge can be undone (NF5)', async () => {
    await expect(confirmNoteMerge(notes, () => ({ refsCount: 2, assetCount: 1 }), 'note_a')).resolves.toBe('note_a')
    const dialog = confirmDestructiveChoice.mock.lastCall?.[0]
    if (!dialog) throw new Error('missing merge dialog')
    expect(dialog).toMatchObject({
      title: 'Merge 2 notes',
      choices: ['Alpha', 'Beta'],
      defaultChoice: 0,
      cancelTitle: 'Cancel',
    })
    expect(dialog.message).toBe('Keep "Alpha". The notes are "Alpha" and "Beta". This merge can be undone. (2 references rewritten, 1 asset moved)')
    expect(JSON.stringify(dialog)).not.toMatch(/note_a|note_b|chosen by id/u)
    confirmDestructiveChoice.mockResolvedValueOnce(null)
    await expect(confirmNoteMerge([{ id: 'note_a', body: 'Alpha' }, { id: 'note_b', body: '' }], () => ({ refsCount: 0, assetCount: 0 }), 'note_a')).resolves.toBeNull()
    expect(confirmDestructiveChoice.mock.lastCall?.[0].message).toBe('Keep "Alpha". The notes are "Alpha" and "New Note". This merge can be undone.')
  })

  it('returns the survivor the user picks, defaulting to the smallest id (NF7)', async () => {
    confirmDestructiveChoice.mockResolvedValueOnce(1)
    await expect(confirmNoteMerge(notes, () => ({ refsCount: 0, assetCount: 0 }), 'note_a')).resolves.toBe('note_b')
    expect(confirmDestructiveChoice.mock.lastCall?.[0].defaultChoice).toBe(0)
    await expect(confirmNoteMerge([{ id: 'note_same', body: 'Same' }, { id: 'note_other', body: 'Same' }], () => ({ refsCount: 0, assetCount: 0 }), 'note_missing')).resolves.toBe('note_other')
    expect(confirmDestructiveChoice.mock.lastCall?.[0].choices).toEqual(['Same', 'Same (2)'])
  })

  it('names tasks and people by title, with one provenance note, and never a raw id (FR73)', async () => {
    await confirmTaskMerge([
      { id: 'task_b', name: 'Later' },
      { id: 'task_a', name: 'First' },
    ], () => ({ refsCount: 1, childTaskCount: 2 }), 'task_a')
    expect(confirmDestructiveChoice.mock.lastCall?.[0]).toMatchObject({
      title: 'Merge 2 tasks',
      choices: ['First', 'Later'],
      defaultChoice: 0,
      message: 'Keep "First". The tasks are "First" and "Later". This merge can be undone. (1 reference rewritten, 2 child tasks reparented, 1 provenance note created)',
    })
    await confirmPersonMerge([
      { id: 'person_b', firstName: 'Bea', lastName: 'Ng' },
      { id: 'person_a', firstName: 'Ann' },
    ], () => ({ refsCount: 0, currentUserWillChange: true }), 'person_a')
    const people = confirmDestructiveChoice.mock.lastCall?.[0]
    expect(people).toMatchObject({
      title: 'Merge 2 people',
      choices: ['Ann', 'Bea Ng'],
      message: 'Keep "Ann". The people are "Ann" and "Bea Ng". This merge can be undone. (current user updated, 1 provenance note created)',
    })
    expect(JSON.stringify(people)).not.toMatch(/person_a|person_b|task_a|chosen by id/u)
    await confirmPersonMerge([{ id: 'person_zz' }, { id: 'person_aa', firstName: 'Ann' }], () => ({ refsCount: 0, currentUserWillChange: false }), 'person_aa')
    expect(confirmDestructiveChoice.mock.lastCall?.[0].choices).toEqual(['Ann', 'Untitled person'])
    expect(JSON.stringify(confirmDestructiveChoice.mock.lastCall?.[0])).not.toMatch(/person_zz/u)
  })

  it('words each survivor\'s own counts when a different pick changes them', async () => {
    const counts = { note_a: { refsCount: 2, assetCount: 0 }, note_b: { refsCount: 5, assetCount: 1 } }
    await confirmNoteMerge(notes, (id) => counts[id as keyof typeof counts], 'note_a')
    expect(confirmDestructiveChoice.mock.lastCall?.[0].message).toBe('Keep "Alpha". The notes are "Alpha" and "Beta". This merge can be undone. If you keep "Alpha": 2 references rewritten. If you keep "Beta": 5 references rewritten, 1 asset moved.')
  })
})
