import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { taskRecord } from '../test/recordFixtures'
import { useAppShellForwardRefs } from './useAppShellForwardRefs'

describe('useAppShellForwardRefs editor states', () => {
  it('editorStates is new on each render', () => {
    const { result, rerender } = renderHook(() => useAppShellForwardRefs())
    const first = result.current.editorStates
    rerender()
    expect(result.current.editorStates).not.toBe(first)
    // a call from the old object reaches the states bound after it was made
    result.current.editorStatesRef.current = { ...result.current.editorStates, task: () => ({ dirty: true, valid: true }) }
    expect(first.task(taskRecord({ id: 'task_1', name: 'T' }))).toEqual({ dirty: true, valid: true })
  })

  it('answers not-dirty, not-valid until the ref is bound, then the bound state', () => {
    const { result } = renderHook(() => useAppShellForwardRefs())
    const task = taskRecord({ id: 'task_1', name: 'T' })
    expect(result.current.editorStates.task(task)).toEqual({ dirty: false, valid: false })
    result.current.editorStatesRef.current = { ...result.current.editorStates, task: () => ({ dirty: true, valid: true }) }
    expect(result.current.editorStates.task(task)).toEqual({ dirty: true, valid: true })
  })
})
