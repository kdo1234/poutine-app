import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { publishAppNotice, resetAppNoticesForTest, useAppNotices } from './appNoticeStore'
import { routineRunFailedNotice } from '../domain/appNotices'
import { tellOutcome, tellRoutineTickResult } from './routineRunNotices'
import type { RoutineTickResult, RoutineTickRun } from '../services/routineService'

afterEach(() => resetAppNoticesForTest())

const tick = (...runs: RoutineTickRun[]): RoutineTickResult => ({ ranRoutineIds: [], failedRoutineIds: [], createdReportIds: [], createdTaskIds: [], runs })
const run = (overrides: Partial<RoutineTickRun> = {}): RoutineTickRun => ({ routineId: 'routine_a', routineName: 'Briefing', actionType: 'prompt', reportId: 'report_a', failed: false, ...overrides })

describe('tellRoutineTickResult (F7/SJ9)', () => {
  it('posts a finished run, opening its report in the main vault, and resolves the routine\'s failure notice', () => {
    const notify = vi.fn()
    const { result } = renderHook(() => useAppNotices())
    act(() => { publishAppNotice(routineRunFailedNotice('/vault', run({ failed: true }))) })
    act(() => tellRoutineTickResult('/vault', tick(run()), notify, true))
    expect(notify).toHaveBeenCalledWith('routine-finished', 'Routine finished: Briefing', 'Its report is ready.', { id: 'open.object', objectId: 'report_a' })
    expect(result.current).toEqual([])
  })

  it('shows a failed run in the error tray and posts it; a sandbox agent\'s failure is posted by main, and another vault\'s report opens nowhere', () => {
    const notify = vi.fn()
    const { result } = renderHook(() => useAppNotices())
    act(() => tellRoutineTickResult('/other', tick(run({ failed: true, reportId: undefined }), run({ routineId: 'routine_b', routineName: 'Agent', actionType: 'sandbox', failed: true })), notify, false))
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith('routine-failed', 'Routine failed: Briefing', "Its report couldn't be saved.", undefined)
    expect(result.current.map((notice) => notice.message)).toEqual([
      'The routine "Briefing" failed. Its report couldn\'t be saved; Poutine tries the run again.',
      'The routine "Agent" failed. Its report says why.',
    ])
  })

  it('posts a sandbox run that failed before its agent started, like any other failed run', () => {
    const notify = vi.fn()
    act(() => tellRoutineTickResult('/vault', tick(run({ routineName: 'Agent', actionType: 'sandbox', failed: true, agentNotStarted: true })), notify, true))
    expect(notify).toHaveBeenCalledWith('routine-failed', 'Routine failed: Agent', 'Its report says why.', expect.anything())
  })

  it('tells of a failed run once: the retries of its report write post nothing again, and its notice carries Open Report', () => {
    const notify = vi.fn()
    const { result } = renderHook(() => useAppNotices())
    act(() => tellRoutineTickResult('/vault', tick(run({ failed: true })), notify, true))
    act(() => tellRoutineTickResult('/vault', tick(run({ failed: true, reportId: undefined })), notify, true))
    act(() => tellRoutineTickResult('/vault', tick(run({ failed: true, reportId: undefined, retry: true })), notify, true))
    expect(notify).toHaveBeenCalledTimes(2)
    act(() => tellRoutineTickResult('/vault', tick(run({ failed: true, reportId: undefined, retry: true })), notify, true))
    expect(notify).toHaveBeenCalledTimes(2)
    expect(result.current).toHaveLength(1)
    expect(result.current[0]?.action).toBeUndefined()
    act(() => tellRoutineTickResult('/vault', tick(run({ failed: true, routineId: 'routine_b' })), notify, true))
    expect(result.current.find((notice) => notice.key.endsWith('routine_b'))?.action).toMatchObject({ kind: 'open-object', objectId: 'report_a' })
  })

  it('tells of the writes a run queued as a routine-approvals-waiting system notification, not an app notice', () => {
    const notify = vi.fn()
    const { result } = renderHook(() => useAppNotices())
    act(() => tellOutcome({ kind: 'approvals-waiting', run: { routineName: 'Briefing' }, labels: ['Add task A', 'Edit B'] }, notify))
    act(() => tellOutcome({ kind: 'approvals-waiting', run: { routineName: 'Briefing' }, labels: [] }, notify))
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith('routine-approvals-waiting', 'Approvals waiting', '2 writes from "Briefing" wait until 8:00 AM: Add task A; Edit B', undefined)
    expect(result.current).toHaveLength(0)
  })

  it('tells of expired approvals as an error notice only, with no system notification; an empty tick tells nothing (offline skips are not runs)', () => {
    const notify = vi.fn()
    const { result } = renderHook(() => useAppNotices())
    act(() => tellOutcome({ kind: 'approvals-expired', root: '/vault', run: { routineId: 'routine_a', routineName: 'Briefing' }, labels: ['Add task A'] }, notify))
    expect(result.current).toHaveLength(1)
    act(() => tellRoutineTickResult('/vault', tick(), notify, true))
    expect(notify).not.toHaveBeenCalled()
    expect(result.current).toHaveLength(1)
  })
})
