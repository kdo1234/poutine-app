import { recordWithDefaults } from '../../domain/newRecord'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { PersonRecord } from '../../domain/types'
import { failedObjectMutationReport, okObjectMutationReport } from '../../test/objectMutationReportFixtures'
import { persistWelcomeCurrentUser, persistWelcomePerson, visibleFirstRunSetupChecks, welcomeFirstNameForCurrentUser, welcomePeople } from './welcomePanelModel'
import { at } from '../../test/at';

const people: PersonRecord[] = [
  recordWithDefaults('person', {
    id: 'person_alex',
    firstName: 'Alex',
    lastName: 'Example',
    createdAt: '2026-05-31T00:00:00.000Z',
    updatedAt: '2026-05-31T00:00:00.000Z',
    pinned: false,
  }),
]

describe('welcomeFirstNameForCurrentUser', () => {
  it('returns the configured current user first name', () => {
    expect(welcomeFirstNameForCurrentUser('person_alex', people)).toBe('Alex')
  })

  it('returns an empty string when the current user is unset or unresolved', () => {
    expect(welcomeFirstNameForCurrentUser('', people)).toBe('')
    expect(welcomeFirstNameForCurrentUser('person_missing', people)).toBe('')
  })

  // Wave 7 (iPhone): on relaunch the persisted-index fast path boots with no loaded
  // records, so Welcome asked "Add Yourself" again (and re-adding made a duplicate "me").
  it('resolves the current user from the read model when no records are loaded', () => {
    const indexed = [{ id: 'person_sam', firstName: 'Sam', lastName: 'Tester', createdAt: '2026-09-27T00:00:00.000Z' }]
    expect(welcomeFirstNameForCurrentUser('person_sam', welcomePeople([], indexed))).toBe('Sam')
  })

  it('prefers loaded records over indexed rows and keeps both sources', () => {
    const indexed = [
      { id: 'person_alex', firstName: 'Old', lastName: 'Name', createdAt: '' },
      { id: 'person_sam', firstName: 'Sam', lastName: 'Tester', createdAt: '' },
    ]
    const merged = welcomePeople(people, indexed)
    expect(merged.map((person) => person.id)).toEqual(['person_alex', 'person_sam'])
    expect(welcomeFirstNameForCurrentUser('person_alex', merged)).toBe('Alex')
  })
})

describe('visibleFirstRunSetupChecks', () => {
  it('shows only failed first-run checks', () => {
    expect(visibleFirstRunSetupChecks([
      { id: 'vaultPath', label: 'Vault path', status: 'passed', detail: 'Ready' },
      { id: 'sqliteIndex', label: 'SQLite index', status: 'pending', detail: 'Indexing' },
      { id: 'modelAvailability', label: 'Model availability', status: 'failed', detail: 'No models' },
    ])).toEqual([
      { id: 'modelAvailability', label: 'Model availability', status: 'failed', detail: 'No models' },
    ])
  })
})

describe('persistWelcomePerson', () => {
  it('persists the welcome person through the mutation coordinator', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const person = at(people, 0)

    await expect(persistWelcomePerson({
      person,
      saveObjectMutation,
    })).resolves.toBeUndefined()

    expect(saveObjectMutation).toHaveBeenCalledWith({
      kind: 'person',
      object: person,
      source: 'orchestrator',
      errorPath: `person/${person.id}.toml`,
    })
  })

  it('throws the coordinator save failure', async () => {
    const saveObjectMutation = vi.fn(async () => failedObjectMutationReport({
      message: 'person save failed',
      kind: 'person',
      objectId: at(people, 0).id,
      source: 'orchestrator',
    }))
    const person = at(people, 0)

    await expect(persistWelcomePerson({
      person,
      saveObjectMutation,
    })).rejects.toThrow('person save failed')
  })
})

describe('persistWelcomeCurrentUser', () => {
  // Wave 7 (Mac): "Add Yourself" wrote currentUserId into the synced settings/settings.yaml,
  // so it spread to every paired device, and the device-local current user stayed unset —
  // the pairing member picker then said "Choose who you are for this vault".
  it('saves the current user device-locally (keyed by vault id) and never into the synced settings file', async () => {
    const saveCurrentUserForVault = vi.fn(async () => {})
    const next = await persistWelcomeCurrentUser({
      vaultPath: '/vaults/home',
      vaultSettings: { vaultId: 'vault_home', systemPrompt: '', currentUserId: '' },
      personId: 'person_kim',
      saveCurrentUserForVault,
    })
    expect(saveCurrentUserForVault).toHaveBeenCalledWith('vault_home', 'person_kim')
    expect(next).toEqual({ vaultId: 'vault_home', systemPrompt: '', currentUserId: 'person_kim' })
  })
})
