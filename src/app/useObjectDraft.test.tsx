import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useObjectDraft } from './useObjectDraft'
import { bindAppHooks, type HookRegistry, type ShellHookContext } from './kindHooks/kindHooks'
import type { ObjectEditorState } from './types'

type Panel = {
  id: string
  state: ObjectEditorState
  blocked?: boolean
  saveKey?: string
  version?: number
}

type DraftConfig = Parameters<typeof useObjectDraft<Panel>>[0]
type DraftOverrides = Partial<Omit<DraftConfig, 'panels' | 'getPanelId' | 'getState' | 'save' | 'delayMs'>>

function renderDraft(initialPanels: Panel[], save = vi.fn(), overrides: DraftOverrides = {}) {
  return {
    save,
    ...renderHook(({ panels }) => useObjectDraft<Panel>({
      panels,
      getPanelId: (panel) => panel.id,
      getState: (panel) => panel.state,
      save,
      delayMs: () => 250,
      ...overrides,
    }), { initialProps: { panels: initialPanels } }),
  }
}

describe('useObjectDraft', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('autosaves the latest dirty valid panel after the configured delay', () => {
    vi.useFakeTimers()
    const initialPanel = { id: 'task-1', state: { dirty: true, valid: true }, version: 1 }
    const { rerender, save } = renderDraft([initialPanel])

    rerender({ panels: [{ ...initialPanel, version: 2 }] })
    act(() => {
      vi.advanceTimersByTime(250)
    })

    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: 'task-1', version: 2 }))
  })

  it('debounces dirty valid panel saves when the draft signature changes', () => {
    vi.useFakeTimers()
    const initialPanel = { id: 'task-1', state: { dirty: true, valid: true }, version: 1 }
    const { rerender, save } = renderDraft([initialPanel], vi.fn(), {
      getChangeSignature: (panel) => String(panel.version ?? 0),
    })

    act(() => {
      vi.advanceTimersByTime(200)
    })
    rerender({ panels: [{ ...initialPanel, version: 2 }] })
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(save).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(50)
    })
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: 'task-1', version: 2 }))
  })

  it('saves immediate-mode dirty valid panels on the next tick without waiting for the debounce delay', () => {
    vi.useFakeTimers()
    const panel = { id: 'task-1', state: { dirty: true, valid: true } }
    const { save } = renderDraft([panel], vi.fn(), {
      saveMode: () => 'immediate',
    })

    expect(save).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(16)
    })
    expect(save).toHaveBeenCalledWith(panel)
    act(() => {
      vi.advanceTimersByTime(250)
    })
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('does not autosave invalid or blocked panels', () => {
    vi.useFakeTimers()
    const { save } = renderDraft([
      { id: 'invalid', state: { dirty: true, valid: false } },
      { id: 'blocked', state: { dirty: true, valid: true }, blocked: true },
    ], vi.fn(), {
      canAutosave: (panel) => !panel.blocked,
    })

    act(() => {
      vi.advanceTimersByTime(250)
    })

    expect(save).not.toHaveBeenCalled()
  })

  it.each(['debounced', 'immediate'] as const)('does not run a pending %s autosave once the object is deleted before the timer fires (APP-4)', (mode) => {
    vi.useFakeTimers()
    const deletedHere = new Set<string>()
    const { save } = renderDraft([{ id: 'task-1', state: { dirty: true, valid: true } }], vi.fn(), {
      saveMode: () => mode,
      canAutosave: (panel) => !deletedHere.has(panel.id),
    })
    // The window deletes the object while the timer is pending, with no re-render in between.
    deletedHere.add('task-1')
    act(() => {
      vi.advanceTimersByTime(250)
    })

    expect(save).not.toHaveBeenCalled()
  })

  it('clears timers for closed panels', () => {
    vi.useFakeTimers()
    const { rerender, save } = renderDraft([{ id: 'task-1', state: { dirty: true, valid: true } }])

    rerender({ panels: [] })
    act(() => {
      vi.advanceTimersByTime(250)
    })

    expect(save).not.toHaveBeenCalled()
  })

  it('saves dirty valid panels before close', () => {
    const panel = { id: 'task-1', state: { dirty: true, valid: true } }
    const { result, save } = renderDraft([panel])

    result.current.saveBeforeClose(panel)

    expect(save).toHaveBeenCalledWith(panel)
  })

  it('closes a panel held open by its late save without saving the same state again, and saves an edit typed meanwhile', async () => {
    let finishSave = () => {}
    const save = vi.fn(() => new Promise<void>((resolve) => { finishSave = resolve }))
    const panel = { id: 'transcript-1', state: { dirty: true, valid: true }, version: 1 }
    const { result } = renderDraft([panel], save, { getChangeSignature: (item) => String(item.version) })

    const late = result.current.saveBeforeClose(panel)
    expect(save).toHaveBeenCalledTimes(1)
    finishSave()
    await late
    // The re-close after the late save: the state still reads dirty (its record has not
    // rendered yet) but is the one just written, so nothing saves and the panel can close.
    expect(result.current.saveBeforeClose(panel)).toBeUndefined()
    expect(save).toHaveBeenCalledTimes(1)
    // An edit typed while the save was resolving changes the state: it saves.
    void result.current.saveBeforeClose({ ...panel, version: 2 })
    expect(save).toHaveBeenCalledTimes(2)
    // Once the panel's timers are cleared (it closed), the next close saves as before.
    result.current.clearAutosaveTimers([panel.id])
    void result.current.saveBeforeClose({ ...panel, version: 2 })
    expect(save).toHaveBeenCalledTimes(3)
  })

  it('does not save blocked dirty valid panels before close', () => {
    const panel = { id: 'task-1', state: { dirty: true, valid: true }, blocked: true }
    const { result, save } = renderDraft([panel], vi.fn(), {
      canAutosave: (item) => !item.blocked,
    })

    result.current.saveBeforeClose(panel)

    expect(save).not.toHaveBeenCalled()
  })

  it('flushes all dirty valid autosaveable panels immediately for lifecycle checkpoints', () => {
    vi.useFakeTimers()
    const panels = [
      { id: 'task-1', state: { dirty: true, valid: true } },
      { id: 'task-2', state: { dirty: true, valid: true } },
      { id: 'invalid', state: { dirty: true, valid: false } },
      { id: 'blocked', state: { dirty: true, valid: true }, blocked: true },
    ]
    const { result, save } = renderDraft(panels, vi.fn(), {
      canAutosave: (panel) => !panel.blocked,
    })

    result.current.saveAllDirty()

    expect(save).toHaveBeenCalledTimes(2)
    expect(save).toHaveBeenCalledWith(panels[0])
    expect(save).toHaveBeenCalledWith(panels[1])

    act(() => {
      vi.advanceTimersByTime(250)
    })
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('a quit flush with an autosave timer still waiting saves now, waits for that save to dispatch, and the timer saves nothing again', async () => {
    vi.useFakeTimers()
    let dispatch: () => void = () => undefined
    const save = vi.fn(() => new Promise<boolean>((resolve) => { dispatch = () => resolve(true) }))
    const panel = { id: 'task-1', state: { dirty: true, valid: true }, version: 1 }
    const { result, rerender } = renderDraft([panel], save)
    rerender({ panels: [{ ...panel, version: 2 }] })
    act(() => { vi.advanceTimersByTime(100) })   // the 250 ms timer has not fired
    expect(save).not.toHaveBeenCalled()

    let settled = false
    const flushed = result.current.saveAllDirty().then(() => { settled = true })
    expect(save).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    dispatch()
    await flushed
    expect(settled).toBe(true)
    act(() => { vi.advanceTimersByTime(500) })
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('resolves saveAllDirty only once every save it started, an in-flight autosave and a save before close, is dispatched', async () => {
    vi.useFakeTimers()
    const dispatched: string[] = []
    const resolvers: Array<() => void> = []
    // Each save dispatches once the read model answers (here: when the test resolves it).
    const save = vi.fn((panel: Panel) => new Promise<boolean>((resolve) => {
      resolvers.push(() => {
        dispatched.push(`${panel.id}@${panel.version ?? 0}`)
        resolve(true)
      })
    }))
    const autosaved = { id: 'task-1', state: { dirty: true, valid: true }, version: 1 }
    const closing = { id: 'task-2', state: { dirty: true, valid: true }, version: 1 }
    const { result, rerender } = renderDraft([autosaved, closing], save)
    act(() => {
      vi.advanceTimersByTime(250)
    })
    expect(save).toHaveBeenCalledTimes(2)
    rerender({ panels: [{ ...autosaved, state: { dirty: false, valid: true } }, closing] })
    result.current.saveBeforeClose(closing)
    rerender({ panels: [{ ...autosaved, state: { dirty: false, valid: true } }, { ...closing, version: 2 }] })

    let settled = false
    const flushed = result.current.saveAllDirty().then(() => { settled = true })
    expect(save).toHaveBeenCalledTimes(4)
    await Promise.resolve()
    expect(settled).toBe(false)
    for (const resolve of resolvers) resolve()
    await flushed
    expect(settled).toBe(true)
    expect(dispatched).toEqual(['task-1@1', 'task-2@1', 'task-2@1', 'task-2@2'])
  })

  it('deduplicates lifecycle saves by save key and clears skipped duplicate timers', () => {
    vi.useFakeTimers()
    const panels = [
      { id: 'project:project_1', saveKey: 'project_1', state: { dirty: true, valid: true }, version: 1 },
      { id: 'project:project_1:mirror', saveKey: 'project_1', state: { dirty: true, valid: true }, version: 0 },
    ]
    const { result, save } = renderDraft(panels, vi.fn(), {
      getSaveKey: (panel) => panel.saveKey ?? panel.id,
    })

    result.current.saveAllDirty()

    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith(panels[0])

    act(() => {
      vi.advanceTimersByTime(250)
    })
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('a quit flush waits for a save started outside the controller (an explicit Save) until it is dispatched, mid-read', async () => {
    // The save reads through the read-model client first (references, labels), then dispatches its write.
    let answerRead: () => void = () => undefined
    const read = new Promise<void>((resolve) => { answerRead = resolve })
    const dispatched: string[] = []
    const taskSaveStub = async (task: { id: string }) => {
      await read
      dispatched.push(task.id)
    }
    const actions = bindAppHooks({ task: {} } as unknown as HookRegistry<'app'>, {} as unknown as ShellHookContext, () => ({ save: taskSaveStub }))
    const { result } = renderDraft([])
    // An explicit Save button (no draft-controller autosave), then the app quits mid-read.
    void (actions.task.save as unknown as (task: { id: string }) => Promise<void>)({ id: 'task_explicit' })
    let flushed = false
    const flush = result.current.saveAllDirty().then(() => { flushed = true })
    await Promise.resolve()
    expect(flushed).toBe(false)
    answerRead()
    await flush
    // The flush that drains the write queue next includes the save.
    expect(dispatched).toEqual(['task_explicit'])
    expect(flushed).toBe(true)
  })
})
