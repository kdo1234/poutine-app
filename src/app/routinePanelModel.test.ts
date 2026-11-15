import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

import { readModelListLoadingLabel } from './readModelListRows'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'
import { deviceTimeZone } from '../domain/dateKeys'
import { routineCanRequestRun, routineCanRunNow, routineRunRequestLabel, routineNextRunLabel, routinePanelModel, routineRunHistoryEmptyLabel, routineRunHistoryItems, routineRunHistoryMore, routineRunHistoryReadLimit, routineRunNowMessage, routineRunnerTimeZone, routineRunsOnChoice, routineRunsOnSelectField, routinePhoneSummaryRows, routineOptionLabel } from './routinePanelModel'
import type { RoutineRunHistoryRow } from './routineReadModel'
import type { RoutineRecord } from '../domain/types'
import { objectSchemas } from '../domain/objectSchemas'
import { at } from '../test/at';

const record = (overrides: Partial<RoutineRecord> = {}): RoutineRecord => (recordWithDefaults('routine', {
  id: 'routine_panel01', name: 'Morning', cron: '0 5 * * *', enabled: true, actionType: 'prompt', prompt: 'Summarize.', runsOnDeviceId: 'device_mac',
  createdAt: '2026-07-01T08:00:00.000Z', updatedAt: '2026-07-01T08:00:00.000Z', pinned: false, archived: false, ...overrides,
}))
const defaultModel = { provider: 'ollama', model: 'llama3' } as const
const panel = (overrides: Partial<RoutineRecord> = {}, lastRun?: RoutineRunHistoryRow) => routinePanelModel(record(overrides), { draftField: (_id, _field, fallback) => fallback, now: new Date(2026, 6, 6, 9, 0), lastRun, defaultModel })

describe('routinePanelModel', () => {
  it('B14/R22b: Next run says which Mac, Reads come from the draft, and a file without reads reads the briefing scopes', () => {
    const now = new Date(2026, 6, 6, 9, 0)
    const withRunner = routinePanelModel(record(), { draftField: (_id, _field, fallback) => fallback, now, defaultModel, runnerName: 'Studio Mac' })
    expect(withRunner.nextRunLabel).toMatch(/ on Studio Mac$/u)
    expect(routinePanelModel(record({ enabled: false }), { draftField: (_id, _field, fallback) => fallback, now, defaultModel, runnerName: 'Mac' }).nextRunLabel).toBe('Disabled')
    expect(withRunner.reads).toEqual(['overdue', 'dueToday', 'urgent'])
    expect(withRunner.readsSummary).toBe('Overdue tasks, tasks due today, urgent tasks')
    const drafted = routinePanelModel(record(), { draftField: <T,>(_id: string, field: string, fallback: T) => (field === 'reads' ? ['projects', 'unknown'] as T : fallback), defaultModel })
    expect(drafted.reads).toEqual(['projects'])
  })

  it('K4: Run on Mac now is offered only where the routine does not run, and says it asked until a newer run lands', () => {
    expect(routineCanRequestRun(record(), 'device_phone')).toBe(true)
    expect(routineCanRequestRun(record(), 'device_mac')).toBe(false)
    expect(routineCanRequestRun(record({ runsOnDeviceId: '' }), 'device_phone')).toBe(false)
    const requestedAt = '2026-07-06T08:30:00.000Z'
    expect(routineRunRequestLabel({ runRequestedAt: requestedAt }, undefined, 'Studio Mac')).toMatch(/^Asked Studio Mac to run it at /u)
    expect(routineRunRequestLabel({ runRequestedAt: requestedAt }, { id: 'report_1', title: 'x', status: 'ok', generatedAt: '2026-07-06T08:31:00.000Z' }, 'Studio Mac')).toBe('')
    expect(routineRunRequestLabel({}, undefined, '')).toBe('')
  })

  it('derives "Last run" from the newest run record (RD-8)', () => {
    expect(panel().lastRunLabel).toBe('Never')
    expect(panel({}, { id: 'report_1', title: 'x', status: 'ok', generatedAt: '2026-07-06T05:00:00.000Z' }).lastRunLabel).not.toBe('Never')
  })

  it('RD-3: labels the model from the runner\'s resolver: the default by name when none is pinned', () => {
    expect(panel().modelLabel).toBe('Default — Ollama · llama3')
    expect(panel({ modelProvider: 'anthropic', model: 'claude-x' }).modelLabel).toBe('Anthropic · claude-x')
  })
  it('RD-3: a missing provider key shows inline on the Model line, only where the routine runs', () => {
    const withKeys = (providerKeyStatus: Partial<Record<'anthropic' | 'ollama' | 'openaiCompatible', boolean>> | null, runsHere = true, overrides: Partial<RoutineRecord> = { modelProvider: 'anthropic', model: 'claude-x' }) =>
      routinePanelModel(record(overrides), { draftField: (_id, _field, fallback) => fallback, defaultModel, providerKeyStatus, runsHere }).modelLabel
    expect(withKeys({ anthropic: false })).toBe('Anthropic · claude-x · ⚠ Anthropic API key is not set. Add it in Settings under API Keys.')
    expect(withKeys({ anthropic: true })).toBe('Anthropic · claude-x')
    expect(withKeys({ anthropic: false }, false)).toBe('Anthropic · claude-x')
    expect(withKeys(null)).toBe('Anthropic · claude-x')
    // An OpenAI-compatible endpoint may run without a key; the default (Ollama) needs none.
    expect(withKeys({ openaiCompatible: false }, true, { modelProvider: 'openaiCompatible', model: 'm' })).toBe('OpenAI-compatible · m')
    expect(withKeys({ anthropic: false }, true, {})).toBe('Default — Ollama · llama3')
  })


  it('RD-6: an unassigned routine has a required "Runs on" error', () => {
    expect(panel({ runsOnDeviceId: undefined }).fieldErrors.runsOnDeviceId).toBe('Choose the device that runs this routine.')
    expect(panel().fieldErrors.runsOnDeviceId).toBeUndefined()
    expect(panel({ cron: '' }).fieldErrors.cron).toBe('Cron expression is empty.')
  })

  it('FR28: an unreadable enabledAt is shown next to "Next run", never a silent never-runs', () => {
    expect(panel({ enabledAt: 'garbage' }).nextRunLabel).toContain('not a valid time')
  })
})

describe('routine run history + Run now (U3)', () => {
  it('RD-1: Test run is offered on the device that runs the routine, On or Off', () => {
    expect(routineCanRunNow({ runsOnDeviceId: 'device_mac' }, 'device_mac')).toBe(true)
    expect(routineCanRunNow({ runsOnDeviceId: '' }, 'device_mac')).toBe(false)
    expect(routineCanRunNow({ runsOnDeviceId: 'device_phone' }, 'device_mac')).toBe(false)
  })

  it('builds one row per past run: title, time, and an error pill for failed runs', () => {
    const open = vi.fn()
    const okSource = routineRunHistoryItems([
      { id: 'report_1', title: 'Daily briefing · 2026-07-06', status: 'ok', generatedAt: '2026-07-06T05:00:00.000Z' },
      { id: 'report_0', title: '', status: 'error', generatedAt: '2026-07-05T05:00:00.000Z' },
    ], open)
    const ok = at(okSource, 0)
    const failed = at(okSource, 1)
    expect(ok).toMatchObject({ id: 'report_1', kind: 'report', title: 'Daily briefing · 2026-07-06' })
    expect(ok.metaItems?.map((item) => item.id)).toEqual(['status', 'generatedAt'])
    expect(failed.title).toBe('report_0')
    const renamed = at(routineRunHistoryItems(
      [{ id: 'report_2', title: 'Routine: routine_morning · 2026-07-06', status: 'ok' }],
      () => {},
      { id: 'routine_morning', label: 'Morning' },
    ), 0)
    expect(renamed.title).toBe('Morning · 2026-07-06')
    expect(failed.metaItems?.[0]).toMatchObject({ id: 'status', label: 'Error', tone: 'urgent' })
    failed.onClick?.()
    expect(open).toHaveBeenCalledWith('report_0')
  })

  it('uses the shared loading and unavailable labels instead of "No runs yet" (READ-5)', () => {
    expect(routineRunHistoryEmptyLabel(undefined, '')).toBe('No runs yet')
    expect(routineRunHistoryEmptyLabel(undefined, 'Write a prompt before running this routine.')).toBe('Write a prompt before running this routine.')
    expect(routineRunHistoryEmptyLabel({ rows: [] }, '')).toBe('No runs yet')
    expect(routineRunHistoryEmptyLabel({ rows: [], loading: true }, 'The routine is already running — try again in a moment.')).toBe(readModelListLoadingLabel)
    expect(routineRunHistoryEmptyLabel({ rows: [], error: 'closed' }, '')).toBe(readModelUnavailableMessage)
  })

  it('describes a Run now outcome for the user', () => {
    expect(routineRunNowMessage({ status: 'ran', reportId: 'report_1' })).toBe('')
    expect(routineRunNowMessage({ status: 'busy' })).toMatch(/already running/i)
    expect(routineRunNowMessage({ status: 'not-runner' })).toMatch(/another device/i)
    expect(routineRunNowMessage({ status: 'no-prompt' })).toMatch(/write a prompt/i)
  })

  it('marks skipped, test and catch-up runs', () => {
    const skippedSource = routineRunHistoryItems([
      { id: 'report_s', title: 's', status: 'skipped', trigger: 'catch-up' },
      { id: 'report_t', title: 't', status: 'ok', trigger: 'test' },
      { id: 'report_c', title: 'c', status: 'ok', trigger: 'catch-up' },
    ], vi.fn())
    const skipped = at(skippedSource, 0)
    const test = at(skippedSource, 1)
    const catchUp = at(skippedSource, 2)
    expect(skipped.metaItems?.map((item) => item.label)).toEqual(['Skipped', 'Catch-up'])
    expect(test.metaItems?.map((item) => item.label)).toEqual(['Done', 'Test run'])
    expect(catchUp.metaItems?.map((item) => item.label)).toEqual(['Done', 'Catch-up'])
  })

  it('B14: a row shows the diff against the previous run, a failed run its first error line, and Retry or Compare', () => {
    const open = vi.fn()
    const retry = vi.fn()
    const compare = vi.fn()
    const latestSource = routineRunHistoryItems([
      { id: 'report_3', title: 'c', status: 'ok' },
      { id: 'report_2', title: 'b', status: 'error' },
      { id: 'report_1', title: 'a', status: 'ok' },
    ], open, undefined, {
      bodies: new Map([
        ['report_3', '- [x] Call Ana\n- Pay rent'],
        ['report_2', '# b run failed\n\n- error: Model unreachable.'],
        ['report_1', '- [ ] Call Ana'],
      ]),
      retry,
      compare,
    })
    const latest = at(latestSource, 0)
    const failed = at(latestSource, 1)
    const first = at(latestSource, 2)
    expect(latest.excerpt).toBe('1 new, 1 done')
    expect(failed.excerpt).toBe('Model unreachable.')
    expect(failed.rowAction).toMatchObject({ id: 'retry', label: 'Retry' })
    failed.rowAction?.onClick()
    expect(retry).toHaveBeenCalledTimes(1)
    expect(latest.rowAction).toMatchObject({ id: 'compare', label: 'Compare' })
    latest.rowAction?.onClick()
    expect(compare.mock.calls).toEqual([['report_1', 'report_3']])
    expect(open).not.toHaveBeenCalled()
    expect(first.rowAction).toBeUndefined()
  })

  it('lists a run that queued writes, with the writes on the row', () => {
    const waiting = at(routineRunHistoryItems([
      { id: 'report_w', title: 'Morning', status: 'needs-approval', approvalNote: 'Delete an object (Harbor)' },
    ], vi.fn()), 0)
    expect(waiting.metaItems?.map((item) => item.label)).toEqual(['Needs approval', 'Delete an object (Harbor)'])
  })
})

describe('run history "Show all" (K3)', () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({ id: `report_${index}`, title: `Run ${index}`, status: 'ok' as const }))

  it('lists the newest 10, and Show all reads every kept run', () => {
    expect(routineRunHistoryReadLimit(false, { rows, totalCount: 23 })).toBe(10)
    expect(routineRunHistoryReadLimit(true, { rows, totalCount: 23 })).toBe(23)
    expect(routineRunHistoryReadLimit(true, { rows: [], totalCount: 3 })).toBe(10)
  })

  it('offers Show all only while runs beyond the listed ones exist', () => {
    const onShowAll = vi.fn()
    const more = routineRunHistoryMore('routine_1', { rows, totalCount: 23 }, onShowAll)
    expect(more).toMatchObject({ key: 'routine-runs:routine_1', totalCount: 23, label: 'Show all' })
    more?.onLoadMore()
    expect(onShowAll).toHaveBeenCalledTimes(1)
    expect(routineRunHistoryMore('routine_1', { rows, totalCount: 10 }, onShowAll)).toBeUndefined()
    expect(routineRunHistoryMore('routine_1', undefined, onShowAll)).toBeUndefined()
  })
})

describe('routineRunsOnChoice — the "Runs on" picker (DeviceAssignment, RD-5/6/15)', () => {
  const directory = { local: { id: 'sync-mac', name: 'Studio Mac', platform: 'mac' as const }, paired: [{ id: 'sync-laptop', name: 'Travel Laptop', platform: 'mac' as const }] }

  it('offers this Mac and every paired Mac by name, keeping the id as the value', () => {
    expect(routineRunsOnChoice('sync-laptop', directory)).toEqual({
      editable: true,
      value: 'sync-laptop',
      options: [{ id: 'sync-mac', name: 'Studio Mac (this device)' }, { id: 'sync-laptop', name: 'Travel Laptop' }],
    })
  })

  it('RD-6: an unassigned routine is empty; an earlier id is not this device', () => {
    expect(routineRunsOnChoice('', directory)).toMatchObject({ editable: true, value: '' })
    expect(routineRunsOnChoice('device_legacy', directory)).toMatchObject({ editable: true, value: 'device_legacy' })
  })

  it('RD-5: an owner this device cannot list stays editable, with a warning option', () => {
    const choice = routineRunsOnChoice('sync-unknown-1234567890', directory)
    expect(choice).toMatchObject({ editable: true, value: 'sync-unknown-1234567890' })
    expect(choice.editable && at(choice.options, 0).name).toBe('⚠ Unknown device')
    expect(choice.editable && choice.warning).toBeTruthy()
  })

  it('is read-only only until the device list loads', () => {
    expect(routineRunsOnChoice('sync-laptop', null)).toEqual({ editable: false, label: 'Loading devices…' })
  })

  it('builds the select field from the schema field, with the device ids as options', () => {
    const field = routineRunsOnSelectField(['sync-mac', 'sync-laptop'])
    expect(field).toMatchObject({ key: 'runsOnDeviceId', label: 'Runs on', type: 'enum', required: true, enumValues: ['sync-mac', 'sync-laptop'], ui: { control: 'select' } })
  })
})

describe('routineNextRunLabel', () => {
  const morning = new Date('2026-07-06T00:00:00.000Z')

  it('says when February 30 or 31 never runs', () => {
    expect(routineNextRunLabel('0 0 30 feb *', true, morning)).toBe('This never runs')
    expect(routineNextRunLabel('0 0 31 feb *', true, morning)).toBe('This never runs')
  })

  it('uses the local dateTime when the runner zone is this device, and names the other zone', () => {
    expect(routineNextRunLabel('0 5 * * *', true, morning)).not.toBe('This never runs')
    const device = deviceTimeZone()
    const runner = device === 'America/New_York' ? 'Europe/Paris' : 'America/New_York'
    const label = routineNextRunLabel('0 5 * * *', true, morning, { runnerTimeZone: runner })
    expect(label).toBe(runner === 'America/New_York' ? '5:00 AM (New York time)' : '5:00 AM (Paris time)')
  })

  it('leaves an unknown runner zone unknown', () => {
    expect(routineNextRunLabel('0 5 * * *', true, morning, { runnerTimeZone: null })).toBe('Unknown time zone')
    expect(routineNextRunLabel('0 5 * * *', true, morning, { runnerTimeZone: 'Not/AZone' })).toBe('Unknown time zone')
  })
})

describe('routineRunnerTimeZone', () => {
  const directory = { paired: [{ id: 'sync-laptop', timeZone: 'America/New_York' }, { id: 'sync-mini' }] }

  it('omits the zone when the draft runs here, and uses the paired zone otherwise', () => {
    expect(routineRunnerTimeZone('sync-mac', 'sync-mac', directory)).toBeUndefined()
    expect(routineRunnerTimeZone('device_legacy', 'sync-mac', directory)).toBeNull()
    expect(routineRunnerTimeZone('sync-laptop', 'sync-mac', directory)).toBe('America/New_York')
    expect(routineRunnerTimeZone('sync-mini', 'sync-mac', directory)).toBeNull()
    expect(routineRunnerTimeZone('sync-gone', 'sync-mac', directory)).toBeNull()
    expect(routineRunnerTimeZone('sync-laptop', 'sync-mac', null)).toBeNull()
  })
})

describe('routinePhoneSummaryRows (B14: the iPhone page is read-only)', () => {
  it('lists State, When, Next run, Reads, Model, Writes and the Mac that runs it', () => {
    const rows = Object.fromEntries(routinePhoneSummaryRows(panel({ writeApproval: 'deny' }), 'Studio Mac'))
    expect(rows).toMatchObject({ State: 'On', When: 'Every day at 5:00 AM', Reads: 'Overdue tasks, tasks due today, urgent tasks', Writes: 'Deny', 'Runs on': 'Studio Mac' })
    expect(rows.Model).toBeTruthy()
    expect(Object.fromEntries(routinePhoneSummaryRows(panel({ enabled: false, cron: '*/5 * * * *' }), ''))).toMatchObject({ State: 'Off', When: '*/5 * * * *', 'Runs on': 'No Mac chosen' })
  })
})

describe('routine option labels (F5)', () => {
  it('option labels come from the TOML', () => {
    for (const key of ['writeApproval', 'missedRun'] as const) {
      const field = objectSchemas.routine.fields.find((candidate) => candidate.key === key)
      expect(field?.enumValues?.length).toBeGreaterThan(0)
      for (const value of field?.enumValues ?? []) expect(routineOptionLabel(key, value)).not.toBe('')
    }
    expect(routineOptionLabel('writeApproval', 'queue')).toBe('Ask (scheduled runs wait until 8:00 AM)')
    expect([routineOptionLabel('writeApproval', 'allow'), routineOptionLabel('writeApproval', 'deny'), routineOptionLabel('missedRun', 'run')]).toEqual(['Allow', 'Deny', 'Run once when it wakes'])
    expect(routineOptionLabel('missedRun', 'skip')).toBe('Skip the missed run')
  })

  it('the phone summary shows the Writes label', () => {
    expect(Object.fromEntries(routinePhoneSummaryRows(panel({ writeApproval: 'queue' }), ''))).toMatchObject({ Writes: routineOptionLabel('writeApproval', 'queue') })
  })
})
