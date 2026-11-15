// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { recordRatchet } from '../test/ratchetRecord'
import { fieldKeyListSites, fieldKeysByKind, scanRepoFieldKeyLists } from './fieldKeyListScan'

// KIND-2: a hand-written catalog of three or more field names of one kind restates the descriptor.
// A catalog is an array or Set of string literals. An object that sets those fields is a write.
// The count only falls (config/principle-ratchets.json `field-key-lists`).

describe('field-key list guard (KIND-2)', () => {
  const byKind = fieldKeysByKind()

  it('finds an array of field keys of one kind', () => {
    const sites = fieldKeyListSites('src/x.ts', "const a = ['dueDate', 'urgent', 'tags']", byKind)
    expect(sites).toHaveLength(1)
    expect(sites[0]?.kind).toBe('task')
    expect(sites[0]?.keys).toEqual(['dueDate', 'tags', 'urgent'])
  })

  it('a Set of field names is the array it holds', () => {
    expect(fieldKeyListSites('src/x.ts', "const a = new Set(['dueDate', 'urgent', 'tags'])", byKind)).toHaveLength(1)
  })

  it('an object that sets fields is a write, not a catalog', () => {
    expect(fieldKeyListSites('src/x.ts', 'const a = { dueDate: 1, urgent: 2, tags: 3 }', byKind)).toHaveLength(0)
    expect(fieldKeyListSites('src/x.ts', 'const a = { dueDate: true, urgent: true, tags: true }', byKind)).toHaveLength(0)
  })

  it('an array that is not only names is not a catalog', () => {
    expect(fieldKeyListSites('src/x.ts', "const a = ['dueDate', 'urgent', 'tags', name]", byKind)).toHaveLength(0)
  })

  it('two keys are not a list', () => {
    expect(fieldKeyListSites('src/x.ts', "const a = ['dueDate', 'urgent']", byKind)).toHaveLength(0)
  })

  it('base fields are not counted', () => {
    expect(fieldKeyListSites('src/x.ts', "const a = ['id', 'createdAt', 'updatedAt', 'format']", byKind)).toHaveLength(0)
  })

  it('ratchets the lists: field-key-lists', () => {
    expect(recordRatchet('KIND-2', 'field-key-lists', scanRepoFieldKeyLists().length)).toBeNull()
  })
})
