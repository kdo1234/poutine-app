// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { kindMapFixture } from '../../test/kindMapFixture'
import { taskRecord } from '../../test/recordFixtures'
import type { RecordsById } from '../../domain/workspaceObjects'
import { forgetOpenedDraft, rememberOpenedDraft } from '../openedDrafts'
import { panelArg, recordForPanel } from './kindPanelArgs'
import type { PanelArgContext } from '../objectStateHelperDeps'

function context(overrides: Partial<RecordsById> = {}, drafts: Record<string, unknown> = {}): PanelArgContext {
  return {
    byId: kindMapFixture<RecordsById>(() => new Map(), overrides),
    draftField: <T>(key: string, field: string, fallback: T) => (`${key}.${field}` in drafts ? drafts[`${key}.${field}`] as T : fallback),
    hasDraft: (key, field) => `${key}.${field}` in drafts,
  }
}

describe('kindPanelArgs', () => {
  afterEach(() => { forgetOpenedDraft('task_1'); forgetOpenedDraft('note_1') })

  it('the loaded record wins', () => {
    const task = taskRecord({ id: 'task_1', name: 'Loaded' })
    expect(recordForPanel('task', 'task_1', context({ task: new Map([['task_1', task]]) }))).toBe(task)
  })

  it("an unloaded id gives that kind's blank with the id", () => {
    const blank = recordForPanel('study', 'study_1', context())
    expect(blank).toMatchObject({ ...createBlankObjectRecord('study', { id: 'study_1' }), createdAt: expect.any(String), updatedAt: expect.any(String) })
    expect(blank.id).toBe('study_1')
  })

  it.each(['task', 'note'] as const)('an unloaded %s with an opened draft gives that record, not a blank', (kind) => {
    const opened = createBlankObjectRecord(kind, { id: `${kind}_1` })
    rememberOpenedDraft(opened)
    expect(recordForPanel(kind, `${kind}_1`, context())).toBe(opened)
  })

  it('person and project answer the id', () => {
    expect(panelArg('person', 'person_1', context())).toBe('person_1')
    expect(panelArg('project', 'project_1', context())).toBe('project_1')
  })

  it('transcript builds from drafts', () => {
    const built = recordForPanel('transcript', 'transcript_1', context({}, { 'transcript_1.date': '2026-01-02', 'transcript_1.name': 'Drafted' }))
    expect(built).toMatchObject({ id: 'transcript_1', name: 'Drafted', date: '2026-01-02' })
  })
})
