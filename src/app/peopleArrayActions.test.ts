// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { makePeopleArrayActions } from './peopleArrayActions'
import type { PeopleFieldTarget } from '../components/panelComposition'
import { peopleFieldKeyForKind } from '../domain/objectKindPeopleConfig'

type PeopleArrayDeps = Parameters<typeof makePeopleArrayActions>[0]

/** A choosing moment's resolver over a test lookup (the app's goes through the reader). */
function resolverFor(personId: (value: string) => string): PeopleArrayDeps['resolvePersonReferences'] {
  return (texts) => Promise.resolve(texts.map((text) => {
    const id = personId(text)
    return { id, label: id ? text.trim() : '' }
  }))
}

function peopleArrayDeps(overrides: Partial<PeopleArrayDeps> = {}): PeopleArrayDeps {
  return {
    draftField: <T,>(_objectKey: string, _field: string, fallback: T) => fallback,
    patchDraft: vi.fn(),
    resolvePersonReferences: resolverFor(() => ''),
    ...overrides,
  }
}

function target(kind: PeopleFieldTarget['kind'], recordId: string, people: string[] = [], draftKey = recordId): PeopleFieldTarget {
  return { kind, recordId, field: peopleFieldKeyForKind(kind) ?? '', draftKey, people }
}

describe('makePeopleArrayActions', () => {
  it('adds the picked person by id and clears the picker text', () => {
    const patchDraft = vi.fn()
    const actions = makePeopleArrayActions(peopleArrayDeps({ patchDraft }))

    actions.addPeopleToField(target('task', 'task_one', ['person_sjajsj']), 'person_wajajaj')

    expect(patchDraft).toHaveBeenCalledWith('task_one', 'assignees', ['person_sjajsj', 'person_wajajaj'])
    expect(patchDraft).toHaveBeenCalledWith('task_one', 'assigneeInput', '')
  })

  it('never adds a name: text that is not a person id adds nothing (KIND-3)', () => {
    const patchDraft = vi.fn()
    const actions = makePeopleArrayActions(peopleArrayDeps({
      patchDraft,
      resolvePersonReferences: resolverFor(() => 'person_amy'),
    }))

    actions.addPeopleToField(target('note', 'note_1', ['person_zoe']), 'Amy')

    expect(patchDraft).not.toHaveBeenCalled()
  })

  it('removes people by id', () => {
    const patchDraft = vi.fn()
    const actions = makePeopleArrayActions(peopleArrayDeps({ patchDraft }))

    actions.removePersonFromField(target('task', 'task_one', ['person_alex', 'person_other']), 'person_alex')

    expect(patchDraft).toHaveBeenCalledWith('task_one', 'assignees', ['person_other'])
  })

  it('keeps every kind\'s people draft as ids: note people unsorted, transcript and project participants sorted', () => {
    const patchDraft = vi.fn()
    const actions = makePeopleArrayActions(peopleArrayDeps({ patchDraft }))

    actions.addPeopleToField(target('note', 'note_1', ['person_zoe']), 'person_amy')
    actions.addPeopleToField(target('transcript', 'transcript_1', ['person_zoe']), 'person_amy')
    // A new project's draft is keyed by its provisional id (APP-2).
    actions.addPeopleToField(target('project', 'project_prov', ['person_zoe'], 'project:project_prov'), 'person_amy')

    expect(patchDraft.mock.calls).toEqual([
      ['note_1', 'people', ['person_zoe', 'person_amy']],
      ['note_1', 'peopleInput', ''],
      ['transcript_1', 'participants', ['person_amy', 'person_zoe']],
      ['transcript_1', 'participantInput', ''],
      ['project:project_prov', 'members', ['person_amy', 'person_zoe']],
      ['project:project_prov', 'participantInput', ''],
    ])
  })

  it('edits a generated kind\'s schema people field with no kind-specific code (KIND-2)', () => {
    const patchDraft = vi.fn()
    const actions = makePeopleArrayActions(peopleArrayDeps({ patchDraft }))

    // team's first person-reference field is `members` (an id[] of people).
    actions.addPeopleToField(target('team', 'team_core', ['person_zoe']), 'person_amy')
    actions.removePersonFromField(target('team', 'team_core', ['person_zoe', 'person_amy']), 'person_zoe')

    expect(patchDraft.mock.calls).toEqual([
      ['team_core', 'members', ['person_zoe', 'person_amy']],
      ['team_core', 'membersInput', ''],
      ['team_core', 'members', ['person_amy']],
    ])
  })

  it('a dictated name is a choosing moment: the person it names is added by id, else it stays as unresolved picker text', async () => {
    const patchDraft = vi.fn()
    const actions = makePeopleArrayActions(peopleArrayDeps({
      patchDraft,
      resolvePersonReferences: resolverFor((value) => value.trim() === 'Amy' ? 'person_amy' : ''),
    }))

    await actions.dictatePersonIntoField(target('note', 'note_1', ['person_zoe']), 'Amy')
    await actions.dictatePersonIntoField(target('note', 'note_1', ['person_zoe']), 'Casey Morgan')

    expect(patchDraft.mock.calls).toEqual([
      ['note_1', 'people', ['person_zoe', 'person_amy']],
      ['note_1', 'peopleInput', ''],
      ['note_1', 'peopleInput', 'Casey Morgan'],
    ])
  })

  it('dictation reports ambiguous', async () => {
    const patchDraft = vi.fn()
    const actions = makePeopleArrayActions(peopleArrayDeps({
      patchDraft,
      resolvePersonReferences: (texts) => Promise.resolve(texts.map(() => ({ id: '', label: '', ambiguousIds: ['person_a', 'person_b'] }))),
    }))
    expect(await actions.dictatePersonIntoField(target('task', 'task_one'), 'Casey')).toEqual({ ambiguous: true })
    expect(patchDraft).toHaveBeenCalledWith('task_one', 'assigneeInput', 'Casey')
    const none = makePeopleArrayActions(peopleArrayDeps())
    expect(await none.dictatePersonIntoField(target('task', 'task_one'), 'Nobody')).toEqual({ ambiguous: false })
  })

  it('a target\'s field chooses the list', async () => {
    const patchDraft = vi.fn()
    const actions = makePeopleArrayActions(peopleArrayDeps({ patchDraft, resolvePersonReferences: resolverFor(() => 'person_lee') }))
    const leads = { ...target('team', 'team_1'), field: 'leads' }
    await actions.dictatePersonIntoField(leads, 'Alex')
    expect(patchDraft).toHaveBeenCalledWith('team_1', 'leads', ['person_lee'])
    expect(patchDraft).toHaveBeenCalledWith('team_1', 'leadsInput', '')
  })
})
