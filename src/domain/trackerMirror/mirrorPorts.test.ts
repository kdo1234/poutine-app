import { recordWithDefaults } from '../newRecord'
import { describe, expect, it, vi } from 'vitest'
import { personDirectoryFromCandidates } from '../personResolver'
import type { PersonRecord } from '../types'
import { createMirrorPeoplePort, mirrorPersonLookupFromDirectory } from './mirrorPorts'

function harness(people: PersonRecord[] = []) {
  const created: PersonRecord[] = []
  const onPersonCreated = vi.fn()
  const port = createMirrorPeoplePort({
    people: mirrorPersonLookupFromDirectory(() => personDirectoryFromCandidates([...people, ...created])),
    createPerson: (person) => {
      created.push(person)
      return Promise.resolve()
    },
    vaultId: 'vault_test',
    now: () => new Date('2026-09-27T10:00:00.000Z'),
    onPersonCreated,
  })
  return { port, created, onPersonCreated }
}

describe('createMirrorPeoplePort onPersonCreated', () => {
  it('fires once, with the new person id and email, when the mirror creates an email-keyed person', async () => {
    const { port, created, onPersonCreated } = harness()
    const id = await port.personForAssignee({ kind: 'person', email: 'Riley@Example.com', displayName: 'Riley' })
    expect(id).toBe(created[0]?.id)
    expect(onPersonCreated).toHaveBeenCalledTimes(1)
    expect(onPersonCreated).toHaveBeenCalledWith(created[0]?.id, 'riley@example.com')
  })

  it('never fires for an assignee that already resolves to an existing person', async () => {
    const existing: PersonRecord = recordWithDefaults('person', {
      id: 'person_riley',
      firstName: 'Riley',
      lastName: '',
      emails: ['riley@example.com'],
      primaryEmail: 'riley@example.com',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    })
    const { port, onPersonCreated } = harness([existing])
    const id = await port.personForAssignee({ kind: 'person', email: 'riley@example.com' })
    expect(id).toBe('person_riley')
    expect(onPersonCreated).not.toHaveBeenCalled()
  })

  it('never fires for an assignee with no email (not mirrorable)', async () => {
    const { port, onPersonCreated } = harness()
    expect(await port.personForAssignee({ kind: 'person' })).toBeNull()
    expect(onPersonCreated).not.toHaveBeenCalled()
  })

  it('fires only once for the same email seen twice in a run (created cache)', async () => {
    const { port, created, onPersonCreated } = harness()
    const first = await port.personForAssignee({ kind: 'person', email: 'bo@example.com', displayName: 'Bo' })
    const second = await port.personForAssignee({ kind: 'person', email: 'bo@example.com', displayName: 'Bo' })
    expect(second).toBe(first)
    expect(created).toHaveLength(1)
    expect(onPersonCreated).toHaveBeenCalledTimes(1)
  })
})
