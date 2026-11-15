import { describe, expect, it } from 'vitest'
import type { ObjectKind } from './types'
import { kindMapFixture } from '../test/kindMapFixture'
import { emptyObjectReferenceIdSets, objectReferenceIdSetsByKind, objectReferenceKinds, uniqueObjectReferenceIds } from './objectReferenceSets'

describe('object reference sets', () => {
  it('normalizes object reference IDs into an order-preserving unique set', () => {
    expect(uniqueObjectReferenceIds([' person_a ', 'person_b', 'person_a', '', 'person_c', 'person_b'])).toEqual([
      'person_a',
      'person_b',
      'person_c',
    ])
  })

  it('creates empty reference ID sets for every object reference kind', () => {
    const sets = emptyObjectReferenceIdSets()

    expect(Object.keys(sets)).toEqual(objectReferenceKinds())
    for (const kind of objectReferenceKinds()) {
      expect(sets[kind]).toEqual(new Set())
    }
  })

  it('indexes object and chat reference IDs by kind', () => {
    const sets = objectReferenceIdSetsByKind(kindMapFixture<Record<ObjectKind, readonly { id: string }[]>>(() => [], {
      person: [{ id: 'person_alex' }],
      project: [{ id: 'project_sample' }],
      task: [{ id: 'task_one' }, { id: 'task_two' }],
      transcript: [{ id: 'transcript_one' }],
      source: [{ id: 'source_one' }],
      routine: [{ id: 'routine_one' }],
      report: [{ id: 'report_one' }],
      card: [{ id: 'card_one' }],
      study: [{ id: 'study_one' }],
      team: [{ id: 'team_one' }],
      learnday: [{ id: 'learnday_one' }],
      learnpack: [{ id: 'learnpack_one' }],
    }), [{ id: 'chat_one' }])

    expect([...sets.person]).toEqual(['person_alex'])
    expect([...sets.task]).toEqual(['task_one', 'task_two'])
    expect([...sets.chat]).toEqual(['chat_one'])
    expect(sets.note.size).toBe(0)
  })
})
