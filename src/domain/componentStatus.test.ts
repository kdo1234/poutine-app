import { describe, expect, it, vi } from 'vitest'
import {
  componentStatuses,
  createRunningStateTracker,
  mlxRunningState,
  ollamaRunningState,
  pairedOllamaRunningState,
  rowRunningState,
  syncRunningState,
  withRowInstallState,
  type ComponentRunningState,
} from './componentStatus'

const at = '2026-10-31T10:00:00.000Z'
const later = '2026-10-31T11:00:00.000Z'

describe('component status model (D7)', () => {
  it('lists the six components in order, a missing report as Not set up at the check time', () => {
    const statuses = componentStatuses({ lan: { state: 'running', checkedAt: later } }, at)
    expect(statuses.map((status) => [status.id, status.running.state, status.running.checkedAt])).toEqual([
      ['ollama', 'not-set-up', at],
      ['mlx', 'not-set-up', at],
      ['sync', 'not-set-up', at],
      ['lan', 'running', later],
    ])
    expect(rowRunningState(statuses, 'ollama-app')?.state).toBe('not-set-up')
    expect(rowRunningState(statuses, 'ffmpeg')).toBeUndefined()
  })

  it.each<[string, ComponentRunningState['state'], boolean, ComponentRunningState['state']]>([
    ['a stopped component without its row installed', 'stopped', false, 'not-set-up'],
    ['an unreachable component without its row installed', 'unreachable', false, 'not-set-up'],
    ['a running component without its row installed', 'running', false, 'running'],
    ['a starting component without its row installed', 'starting', false, 'starting'],
    ['a stopped component with its row installed', 'stopped', true, 'stopped'],
  ])('%s shows as %s → %s', (_name, state, installed, shown) => {
    const statuses = withRowInstallState(componentStatuses({ mlx: { state, checkedAt: at } }, at), () => installed)
    expect(rowRunningState(statuses, 'mlx-lm')?.state).toBe(shown)
  })

  it.each([
    [{ state: 'stopped' as const, model: null }, { state: 'stopped', reason: 'starts with the first MLX chat', checkedAt: at }],
    [{ state: 'starting' as const, model: 'org/model' }, { state: 'starting', reason: 'org/model', checkedAt: at }],
    [{ state: 'running' as const, model: 'a, b' }, { state: 'running', reason: 'a, b', checkedAt: at }],
  ])('MLX server pool %o', (server, expected) => {
    expect(mlxRunningState(server, at)).toEqual(expected)
  })

  it('Ollama follows the reachability check', () => {
    expect(ollamaRunningState(null)).toBeUndefined()
    expect(ollamaRunningState({ checkedAt: at })).toEqual({ state: 'running', checkedAt: at })
    expect(ollamaRunningState({ checkedAt: at, loadError: 'Ollama is not running.' })).toEqual({ state: 'unreachable', reason: 'Ollama is not running.', checkedAt: at })
  })

  it.each([
    ['never synced', {}, undefined],
    ['a LAN success', { lan: { lastSuccessAt: at } }, { state: 'running', checkedAt: at }],
    ['the latest success of both paths', { lan: { lastSuccessAt: at }, remote: { lastSuccessAt: later } }, { state: 'running', checkedAt: later }],
    ['an error newer than the success', { remote: { lastSuccessAt: at, lastError: 'Remote refused the push.', lastErrorAt: later } }, { state: 'stopped', reason: 'Remote refused the push.', checkedAt: later }],
    ['an error older than the success', { lan: { lastSuccessAt: later, lastError: 'Old.', lastErrorAt: at } }, { state: 'running', checkedAt: later }],
  ])('sync: %s', (_name, record, expected) => {
    expect(syncRunningState(record)).toEqual(expected)
  })

  it('a tracked process is Not set up until its first start and reports only real changes', () => {
    const changed = vi.fn()
    const tracker = createRunningStateTracker(changed)
    expect(tracker.read(at)).toEqual({ state: 'not-set-up', checkedAt: at })
    tracker.set('starting')
    tracker.set('running')
    tracker.set('running')
    expect(changed).toHaveBeenCalledTimes(2)
    tracker.set('stopped', 'exited unexpectedly')
    expect(tracker.read(later)).toEqual({ state: 'stopped', reason: 'exited unexpectedly', checkedAt: later })
    tracker.set('running')
    expect(tracker.read(later)).toEqual({ state: 'running', checkedAt: later })
    expect(changed).toHaveBeenCalledTimes(4)
  })
})

describe('pairedOllamaRunningState', () => {
  it.each([
    [{ enabled: false, sharing: true, paired: 1 }, 'not-set-up'],
    [{ enabled: true, sharing: true, paired: 1 }, 'running'],
    [{ enabled: true, sharing: false, paired: 1 }, 'stopped'],
    [{ enabled: true, sharing: false, paired: 0 }, 'stopped'],
  ] as const)('%j is %s', (input, state) => {
    expect(pairedOllamaRunningState(input)).toMatchObject({ state })
  })
})
