// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { objectKinds } from '../../domain/objectKindConfig'
import { kindMapFixture } from '../../test/kindMapFixture'
import { taskRecord } from '../../test/recordFixtures'
import type { KindRecords } from '../../domain/workspaceObjects'
import type { ObjectStateHelpersDeps } from '../objectStateHelperDeps'
import { makeEditorStates } from './kindEditorStates'
import type { EditorStateContext } from './kindHooks'
import { uiHooks } from './uiHooks.generated'

const references = {} as EditorStateContext['references']
const study = { id: 'study_1', slug: 'saved' }

function contextOver(drafts: Record<string, unknown>, records: Partial<KindRecords> = {}): EditorStateContext {
  const deps = {
    records: kindMapFixture<KindRecords>(() => [], records),
    draftField: (key: string, field: string, fallback: unknown) => (`${key}.${field}` in drafts ? drafts[`${key}.${field}`] : fallback),
    objectFieldDrafts: {},
  } as unknown as ObjectStateHelpersDeps
  return { deps, view: null, references }
}

describe('kindEditorStates', () => {
  it('every kind has a function', () => {
    const states = makeEditorStates(contextOver({}))
    expect(Object.keys(states).sort()).toEqual([...objectKinds].sort())
    for (const kind of objectKinds) expect(typeof states[kind]).toBe('function')
  })

  it('a kind with no hook is schema-driven', () => {
    expect(Object.keys(uiHooks.study)).not.toContain('editorState')
    const clean = makeEditorStates(contextOver({}, { study: [study] as never })).study(study as never)
    expect(clean).toEqual({ dirty: false, valid: true })
    const edited = makeEditorStates(contextOver({ 'study_1.slug': 'changed' }, { study: [study] as never })).study(study as never)
    expect(edited).toEqual({ dirty: true, valid: true })
    const blank = makeEditorStates(contextOver({ 'study_1.slug': ' ' }, { study: [study] as never })).study(study as never)
    expect(blank.valid).toBe(false)
  })

  it('a declared hook gets the arg and context', () => {
    const hook = vi.spyOn(uiHooks.task as { editorState: (...args: unknown[]) => unknown }, 'editorState').mockReturnValue({ dirty: true, valid: false })
    const ctx = contextOver({})
    const task = taskRecord({ id: 'task_1', name: 'T' })
    expect(makeEditorStates(ctx).task(task)).toEqual({ dirty: true, valid: false })
    expect(hook).toHaveBeenCalledWith(task, ctx)
    hook.mockRestore()
  })
})
