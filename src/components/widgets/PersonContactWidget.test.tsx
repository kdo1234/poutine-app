import { render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ObjectFieldSchema } from '../../domain/objectSchemas'
import type { PersonRecord } from '../../domain/types'
import PersonContactWidget from './PersonContactWidget'

const state = vi.hoisted(() => ({
  lazy: { status: 'loading' } as { status: string; object?: unknown },
  persisted: true,
  drafts: {} as Record<string, string>,
  fields: vi.fn(),
  counted: vi.fn(),
}))
vi.mock('../../app/contexts/WorkspaceContextHooks', () => ({ useWorkspace: () => ({ objectRepository: {} }) }))
vi.mock('../../app/contexts/VaultRecordsHooks', () => ({ useVaultRecords: () => ({ isWorkspaceObjectPersisted: () => state.persisted }) }))
vi.mock('../../app/contexts/RecordActionsContextHooks', () => ({ useRecordActions: () => ({ saveObjectMutation: vi.fn(), personMergePeople: vi.fn() }) }))
vi.mock('../../app/contexts/VaultSettingsContextHooks', () => ({ useVaultSettings: () => ({ vaultSettings: {}, vaultPath: '/vault' }) }))
vi.mock('../../app/contexts/VaultDraftsContextHooks', () => ({
  useVaultDrafts: () => ({ draftField: (_id: string, field: string, fallback: unknown) => state.drafts[field] ?? fallback }),
}))
vi.mock('../../app/readModel/hooks', () => ({ useReadModelView: () => ({ read: () => null }) }))
vi.mock('../../app/useLazyWorkspaceObject', () => ({ useLazyWorkspaceObject: () => state.lazy }))
vi.mock('../../services/vaultSettings', () => ({ vaultSettingsKeyFor: () => 'vault-key' }))
vi.mock('../../app/peopleDirectoryLookupStatus', () => ({ usePeopleDirectoryStatus: () => 'idle' }))
vi.mock('../../app/personDirectory', () => ({ countOtherPeopleNamed: (_model: unknown, _id: string, name: string) => { state.counted(name); return 2 } }))
vi.mock('../PersonContactFields', () => ({ PersonContactFields: (props: unknown) => { state.fields(props); return null } }))

const saved = { id: 'person_a', firstName: 'Alex', lastName: 'Morgan', emails: [] } as unknown as PersonRecord
const renderWidget = (record: PersonRecord = saved) => render(<PersonContactWidget kind="person" record={record} recordId="person_a" errorKey="person:person_a"
  field={{ key: 'emails' } as ObjectFieldSchema} fields={[]} value={undefined} error="" disabled={false} onChange={() => undefined} />)
const lastProps = () => state.fields.mock.lastCall?.[0] as { person?: PersonRecord; otherPeopleWithSameName: number }

describe('PersonContactWidget', () => {
  beforeEach(() => {
    state.lazy = { status: 'loading' }
    state.persisted = true
    state.drafts = {}
    state.fields.mockClear()
    state.counted.mockClear()
  })

  it('passes a saved person only once it is loaded', () => {
    renderWidget()
    expect(lastProps().person).toBeUndefined()
    state.lazy = { status: 'loaded', object: saved }
    renderWidget()
    expect(lastProps().person).toBe(saved)
    state.persisted = false
    renderWidget()
    expect(lastProps().person).toBeUndefined()
  })

  it('counts other people with the draft name', () => {
    state.drafts = { firstName: ' Riley ', lastName: 'Casey' }
    renderWidget()
    expect(state.counted).toHaveBeenLastCalledWith('Riley Casey')
    expect(lastProps().otherPeopleWithSameName).toBe(2)
    state.drafts = {}
    renderWidget()
    expect(state.counted).toHaveBeenLastCalledWith('Alex Morgan')
  })
})
