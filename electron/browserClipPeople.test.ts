import { describe, expect, it, vi } from 'vitest'
import type { PersonCandidateRow, PersonNameMatches } from '../src/services/readModel/personIndex'
import { checkedClipOwnerId, clipPersonById, searchClipPeople, type ClipPeopleReader } from './browserClipPeople'
import { objectPickerSizes } from '../src/domain/objectPickerSizes'

function person(id: string, firstName: string, lastName = '', archived = false): PersonCandidateRow {
  return { id, firstName, lastName, emails: [], favorite: false, archived, createdAt: '', updatedAt: '' }
}

const susie = person('person_susie', 'Susie', 'Example')
const riley = person('person_riley', 'Riley', 'Other')

function reader(people: PersonCandidateRow[], matches: Partial<PersonNameMatches> = {}): ClipPeopleReader & { nameMatches: ReturnType<typeof vi.fn>; byIds: ReturnType<typeof vi.fn> } {
  return {
    nameMatches: vi.fn(async () => ({ name: [], firstName: [], prefix: [], fuzzy: [], ...matches })),
    byIds: vi.fn(async (_vaultId: string, ids: readonly string[]) => people.filter((row) => ids.includes(row.id))),
  }
}

describe('browser clip people (KIND-3, READ-1)', () => {
  it('searches through the index name lookups, bounded, archived people left out', async () => {
    const many = Array.from({ length: 40 }, (_, index) => person(`person_p${index}`, `Sam${index}`))
    const index = reader([], { prefix: [...many, person('person_gone', 'Sam', 'Gone', true)] })
    const found = await searchClipPeople(index, 'vault_1', '  Sam  ')
    expect(index.nameMatches).toHaveBeenCalledWith('vault_1', 'Sam')
    expect(found).toHaveLength(objectPickerSizes.clipPeople)
    expect(found.some((entry) => entry.id === 'person_gone')).toBe(false)
    await expect(searchClipPeople(index, 'vault_1', '   ')).resolves.toEqual([])
  })

  it('labels a person by name', async () => {
    await expect(clipPersonById(reader([susie]), 'vault_1', 'person_susie')).resolves.toEqual({ id: 'person_susie', label: 'Susie Example' })
  })

  it('accepts an existing person id and no owner at all', async () => {
    await expect(checkedClipOwnerId(reader([susie]), 'vault_1', 'person_susie')).resolves.toBe('person_susie')
    await expect(checkedClipOwnerId(reader([susie]), 'vault_1', '')).resolves.toBe('')
    await expect(checkedClipOwnerId(reader([susie]), 'vault_1', undefined)).resolves.toBe('')
  })

  it('refuses a typed name, a name prefix and an id of no person', async () => {
    const index = reader([susie, riley])
    await expect(checkedClipOwnerId(index, 'vault_1', 'Susie Example')).rejects.toThrow(/picked from the list/u)
    await expect(checkedClipOwnerId(index, 'vault_1', 'Sus')).rejects.toThrow(/picked from the list/u)
    await expect(checkedClipOwnerId(index, 'vault_1', 'person_nobody')).rejects.toThrow(/not a person in this vault/u)
    expect(index.nameMatches).not.toHaveBeenCalled()
  })

  it('fails closed when the index cannot answer (READ-2)', async () => {
    const index: ClipPeopleReader = { nameMatches: vi.fn(), byIds: vi.fn(async () => { throw new Error('The vault has no built index yet.') }) }
    await expect(checkedClipOwnerId(index, 'vault_1', 'person_susie')).rejects.toThrow(/could not check the task owner/u)
  })
})
