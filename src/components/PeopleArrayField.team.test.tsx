import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TeamRecord } from '../domain/types'
import type { PersonReferenceResolution } from '../app/personDirectory'
import { makePeopleArrayActions } from '../app/peopleArrayActions'
import { objectSchemas } from '../domain/objectSchemas'

// A team's people lists through the one people editor: each dictated name adds its person to the field
// as it is when the answer arrives (two dictations in flight both land), and an ambiguous name says so.

type InputProps = { label: string; error: string; onBlur: () => void; onDictation: (text: string) => void; onAdd: (id: string) => void; items: Array<{ id: string }> }
const rendered: Record<string, InputProps> = {}
const drafts: Record<string, Record<string, unknown>> = {}
const pending = new Map<string, (answer: PersonReferenceResolution) => void>()
const lookup = { unavailable: '' }
const draftValue = <T,>(id: string, field: string, fallback: T): T => (drafts[id]?.[field] as T | undefined) ?? fallback
const patchDraft = (id: string, field: string, value: unknown) => { drafts[id] = { ...drafts[id], [field]: value } }
const actions = makePeopleArrayActions({
  draftField: draftValue,
  patchDraft,
  resolvePersonReferences: (texts) => new Promise<PersonReferenceResolution[]>((resolve) => { pending.set(at(texts, 0), (answer) => resolve([answer])) }),
})

vi.mock('../app/contexts/PanelHelpersContextHooks', () => ({
  usePanelKit: () => ({ ...actions, renderPeopleObjectReferenceInput: (props: InputProps) => { rendered[props.label] = props; return null } }),
}))
vi.mock('../app/contexts/VaultDraftsContextHooks', () => ({
  useVaultDrafts: () => ({
    draftField: draftValue,
    patchDraft,
    patchDrafts: vi.fn(),
    markObjectFieldTouched: vi.fn(),
    shouldShowObjectFieldError: () => false,
    pendingPeopleArrayPersonTargets: new Map(),
  }),
}))
vi.mock('../app/contexts/ReferencesContextHooks', () => ({
  useReferences: () => ({
    personReferenceLabel: (id: string) => id,
    personCurrentId: (id: string) => id,
    personLookupUnavailableMessage: () => lookup.unavailable,
  }),
}))
const finish = vi.fn()
vi.mock('../app/fieldUndoSession', () => ({ finishFieldUndoSession: (key?: string) => finish(key) }))
vi.mock('../app/contexts/NavigationContextHooks', () => ({ useNavigation: () => ({ openNamedObjectDraft: vi.fn() }) }))

import { PeopleArrayField } from './PeopleArrayField'
import { at } from '../test/at'

const team = { id: 'team_platform', name: 'Platform', members: ['person_alex'], leads: [], subteams: [], description: '', createdAt: '', updatedAt: '', pinned: false, archived: false } as TeamRecord
const teamField = (key: string) => objectSchemas.team.fields.find((field) => field.key === key)
const renderTeamList = (key: 'members' | 'leads') => render(<PeopleArrayField kind="team" record={team} field={teamField(key)} />)

describe('team people lists through PeopleArrayField', () => {
  beforeEach(() => {
    for (const key of Object.keys(drafts)) delete drafts[key]
    pending.clear()
  })

  it('two dictations in flight both add their person (no stale member list)', async () => {
    renderTeamList('members')
    const members = at(rendered, 'Members')
    members.onDictation('Bea')
    members.onDictation('Cy')
    await act(async () => {
      pending.get('Cy')!({ id: 'person_cy', label: 'Cy' })
      await Promise.resolve()
      pending.get('Bea')!({ id: 'person_bea', label: 'Bea' })
      await Promise.resolve()
    })
    expect(at(drafts, 'team_platform').members).toEqual(['person_alex', 'person_cy', 'person_bea'])
  })

  it('shows the shared unavailable message while the members\' people can\'t be looked up (READ-5)', () => {
    lookup.unavailable = 'The vault index is unavailable right now.'
    renderTeamList('members')
    expect(at(rendered, 'Members').error).toBe('The vault index is unavailable right now.')
    lookup.unavailable = ''
  })

  it('says several people match an ambiguous dictated name, and keeps the text unresolved', async () => {
    renderTeamList('leads')
    await act(async () => {
      at(rendered, 'Leads').onDictation('Casey')
      pending.get('Casey')!({ id: '', label: '', ambiguousIds: ['person_c1', 'person_c2'] })
      await Promise.resolve()
    })
    expect(at(drafts, 'team_platform').leadsInput).toBe('Casey')
    expect(at(rendered, 'Leads').error).toMatch(/several people match/i)
  })

  it('ends the field undo session of the team when the people input loses focus', () => {
    renderTeamList('members')
    at(rendered, 'Members').onBlur()
    expect(finish).toHaveBeenCalledWith('team_platform')
  })

  it('leads edits leads, not members', () => {
    renderTeamList('leads')
    at(rendered, 'Leads').onAdd('person_lee')
    expect(at(drafts, 'team_platform').leads).toEqual(['person_lee'])
    expect(drafts.team_platform).not.toHaveProperty('members')
  })
})
