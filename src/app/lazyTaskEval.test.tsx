import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createTaskEvalFacade, createTaskEvalStore, type TaskEvalApi } from './lazyTaskEval'

function fakeApi(overrides: Partial<TaskEvalApi> = {}) {
  return {
    renderPanel: vi.fn(() => <p>eval panel</p>),
    resetEvalTabState: vi.fn(),
    syncTaskEvalStatusFromJob: vi.fn(() => true),
    loadTaskEvalPairsFile: vi.fn(async () => true),
    taskEvalStatusFor: vi.fn(() => ({ phase: 'running', message: 'Running' })),
    stopTaskEvalRun: vi.fn(),
    ...overrides,
  } as unknown as TaskEvalApi
}

describe('lazy eval runtime facade', () => {
  it('answers with the initial state and queues work until the runtime publishes', async () => {
    const store = createTaskEvalStore()
    const facade = createTaskEvalFacade(store)
    render(<>{facade.renderPanel('eval', undefined, 'eval:1')}</>)
    expect(screen.getByText('Loading eval…')).toBeInTheDocument()
    expect(facade.taskEvalStatusFor('pairs')).toEqual({ phase: 'idle', message: 'Idle' })
    expect(facade.taskEvalStatusFor('eval')).toEqual({ phase: 'idle', message: 'Ready' })

    facade.resetEvalTabState('pairs')
    expect(facade.syncTaskEvalStatusFromJob('eval', '/vault/eval.json')).toBe(false)
    facade.stopTaskEvalRun('eval')
    const loading = facade.loadTaskEvalPairsFile('/vault/pairs.json', true)

    const api = fakeApi()
    store.publish(api)
    await expect(loading).resolves.toBe(true)
    expect(api.resetEvalTabState).toHaveBeenCalledWith('pairs')
    expect(api.syncTaskEvalStatusFromJob).toHaveBeenCalledWith('eval', '/vault/eval.json')
    expect(api.stopTaskEvalRun).toHaveBeenCalledWith('eval')
    expect(api.loadTaskEvalPairsFile).toHaveBeenCalledWith('/vault/pairs.json', true)
  })

  it('delegates to the latest published runtime and notifies subscribers', () => {
    const store = createTaskEvalStore()
    const facade = createTaskEvalFacade(store)
    const listener = vi.fn()
    store.subscribe(listener)
    store.publish(fakeApi())
    const latest = fakeApi({ taskEvalStatusFor: vi.fn(() => ({ phase: 'idle', message: 'Latest' })) } as Partial<TaskEvalApi>)
    store.publish(latest)
    expect(listener).toHaveBeenCalledTimes(2)
    expect(facade.taskEvalStatusFor('eval')).toEqual({ phase: 'idle', message: 'Latest' })
    expect(facade.syncTaskEvalStatusFromJob('eval')).toBe(true)
  })
})
