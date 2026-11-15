// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { rowDockContextFixture } from './tests/rowDockContext'
import { personUiHooks } from './person.ui'
import { editorStateOverRecords } from './tests/editorStateContext'
import { createWorkspaceIndex } from '../../test/nodeSqliteIndex'
import { personRecordFixture } from '../../test/recordFixtures'
import { testReadModelView } from '../../test/readModelTestClient'

const row = { id: 'x_1', name: 'Alex', pinned: false, archived: false }

describe('person ui hooks', () => {
  it('person row has its title, opener and pills', () => {
    const ctx = rowDockContextFixture()
    const item = personUiHooks.rowDockItem(row as never, {}, ctx)
    expect(item.title).toBe('Alex')
    expect(item.metaItems?.map((pill) => pill.label)).toEqual([])
    item.onClick?.()
    expect(ctx.openObjectKindPanel).toHaveBeenCalledWith('person', 'x_1', undefined)
  })
})

describe('person editorState', () => {
  it('person editorState reads its drafts and records', () => {
    const { saved, edited } = editorStateOverRecords('person', personUiHooks.editorState, true, { field: 'firstName', value: 'Edited' })
    expect(edited.dirty).toBe(true)
    expect(saved.dirty).toBe(false)
  })
})

describe('person recordChooser', () => {
  it('person recordChooser resolves me and exact names through the person resolver', async () => {
    const people = [personRecordFixture({ id: 'person_current', firstName: 'Riley', lastName: 'Example' }), personRecordFixture({ id: 'person_taylor', firstName: 'Taylor', lastName: 'Example' })]
    const view = testReadModelView((await createWorkspaceIndex('/vault', [], [], people)).index)
    const options = { personRecords: people, currentUserId: 'person_current' }
    expect(personUiHooks.recordChooser(view, 'me', options)).toEqual({ status: 'resolved', id: 'person_current' })
    expect(personUiHooks.recordChooser(view, 'Taylor', options)).toEqual({ status: 'resolved', id: 'person_taylor' })
    expect(personUiHooks.recordChooser(view, 'Nobody', options)).toEqual({ status: 'none' })
  })
})
