import { createElement, type ReactNode } from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { makePersonDirectory } from './personDirectory'
import { personDraftFieldErrors, personDraftModel } from './personPanelModel'
import { useAiTaskHelpers } from './useAiTaskHelpers'
import { createWorkspaceIndex } from '../test/nodeSqliteIndex'
import { personRecordFixture } from '../test/recordFixtures'
import { fakeReadModelView, ReadModelTestProvider, testReadModelReader } from '../test/readModelTestClient'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'

describe('person directory unavailability (READ-5)', () => {
  it('stays reported for every question the read model could not answer, not only the last read', () => {
    // Labels by id can't be answered; the redirect read after them can.
    const directory = makePersonDirectory({
      personRecords: [],
      readModel: fakeReadModelView({ personCandidatesByIds: () => undefined, personRedirects: () => ({}) }),
    })
    expect(directory.byId('person_a')).toBeNull()
    expect(directory.redirect('person_a')).toBeNull()
    expect(directory.unavailableMessage()).toBe(readModelUnavailableMessage)
  })

  it('is not reported while an answer is only still loading, nor once the question is answered', () => {
    let answered = false
    const directory = makePersonDirectory({
      personRecords: [],
      readModel: fakeReadModelView({ personCandidatesByIds: () => (answered ? [] : undefined) }),
    })
    directory.byId('person_a')
    expect(directory.unavailableMessage()).toBe(readModelUnavailableMessage)
    answered = true
    directory.byId('person_a')
    expect(directory.unavailableMessage()).toBe('')
    const loading = makePersonDirectory({ personRecords: [], readModel: fakeReadModelView({}) })
    loading.byId('person_a')
    expect(loading.unavailableMessage()).toBe('')
  })
})

describe('person panel name errors', () => {
  it('never says a person name must be unique (same-name people are allowed)', () => {
    const model = personDraftModel('person_a', {
      existingPerson: personRecordFixture({ id: 'person_a', firstName: 'Casey', lastName: 'Morgan' }),
      draftField: (_key, _field, fallback) => fallback,
    })
    const errors = personDraftFieldErrors(model, { shouldShowObjectFieldError: () => true })
    expect(Object.values(errors).join(' ')).not.toMatch(/unique/i)
  })
})

describe('the people roster (an allowed whole-table read) is read only when an eval needs it', () => {
  async function render(personRosterWanted: boolean) {
    const { index } = await createWorkspaceIndex('/vault', [], [], [personRecordFixture({ id: 'person_unloaded', firstName: 'Unloaded' })])
    const deps = new Proxy({ readModel: testReadModelReader(index), personById: new Map(), personRosterWanted } as Record<string, unknown>, {
      get: (target, key: string) => (key in target ? target[key] : undefined),
    })
    const wrapper = ({ children }: { children: ReactNode }) => createElement(ReadModelTestProvider, { index, children })
    const hook = renderHook(() => useAiTaskHelpers(deps as never), { wrapper })
    return { ...hook, index }
  }

  it('does not read the roster at render while no eval needs it', async () => {
    const { result, index } = await render(false)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(result.current.taskEvalAssigneeContext()).not.toContain('person_unloaded')
    index.db.close()
  })

  it('reads it while an eval panel is open', async () => {
    const { result, index } = await render(true)
    await waitFor(() => expect(result.current.taskEvalAssigneeContext()).toContain('- Unloaded: person_unloaded'))
    index.db.close()
  })
})
