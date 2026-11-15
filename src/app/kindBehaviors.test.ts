import { describe, expect, it } from 'vitest'
import { chatLabelFor, panelTitleFor } from './kindBehaviors'
import type { ObjectKind } from '../domain/types'

const registered: readonly ObjectKind[] = ['task', 'note', 'paper', 'source', 'routine', 'report', 'card', 'transcript', 'person', 'project']

describe('kind behavior registry', () => {
  it('registers a panel title and a chat label for each kind that has one', () => {
    for (const kind of registered) {
      expect(panelTitleFor(kind)).toEqual(expect.any(Function))
      expect(chatLabelFor(kind)).toEqual(expect.any(Function))
    }
    expect(panelTitleFor('study')).toBeUndefined()
    expect(chatLabelFor('team')).toBeUndefined()
  })
})
