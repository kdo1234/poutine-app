import { afterEach, describe, expect, it } from 'vitest'
import { resetSyncStatusStoreForTests } from './syncStatusStore'
import { setWindowOllamaState, windowComponentStates } from './windowComponentStates'

describe('windowComponentStates', () => {
  afterEach(() => {
    setWindowOllamaState(undefined)
    resetSyncStatusStoreForTests()
  })

  it('reports Ollama once checked and leaves out a part nobody has reported', () => {
    expect(windowComponentStates('/vault')).toEqual({})
    const at = '2026-11-09T10:00:00.000Z'
    setWindowOllamaState({ state: 'unreachable', reason: 'Ollama is not running.', checkedAt: at })
    expect(windowComponentStates('/vault')).toEqual({ ollama: { state: 'unreachable', reason: 'Ollama is not running.', checkedAt: at } })
  })
})
