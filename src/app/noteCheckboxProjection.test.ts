// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from '../domain/objectYaml'
import type { NoteRecord, TaskRecord } from '../domain/types'
import { createRoutineRunLease } from '../services/routineRunLease'
import {
  claimNoteCheckboxProjection,
  createNoteCheckboxReconciler,
  isNoteCheckboxProjectionClaimed,
  makePlainNoteCheckbox,
  projectTaskNameIntoClosedBodies,
  projectTaskStatusIntoClosedBodies,
  reactToIndexTransitions,
  reconcileNoteCheckboxNames,
  reconcileNoteCheckboxTicks,
  registerNoteCheckboxProjectionDeps,
  type NoteCheckboxHandoffChannel,
  type NoteCheckboxHandoffMessage,
  type NoteCheckboxProjectionDeps,
} from './noteCheckboxProjection'
import { at } from '../test/at';

function note(id: string, body: string): NoteRecord {
  return { id, body, people: [], pinned: false, archived: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } as unknown as NoteRecord
}

function task(id: string, status: TaskRecord['status']): TaskRecord {
  return { id, name: 'Pay rent', status, assignees: [], pinned: false, archived: false, createdAt: '', updatedAt: '' } as unknown as TaskRecord
}

function makeDeps(notes: NoteRecord[], links: Array<{ fromKind: string; fromId: string; toId: string }>) {
  const store = new Map(notes.map((record) => [record.id, record]))
  const saveNote = vi.fn(async (_kind: string, _previous: NoteRecord, next: NoteRecord) => {
    store.set(next.id, next)
  })
  const deps: NoteCheckboxProjectionDeps = {
    vaultPath: '/vault',
    linksTo: async (id) => links.filter((link) => link.toId === id),
    loadBody: async (_kind, id) => store.get(id) ?? null,
    saveBody: saveNote as NoteCheckboxProjectionDeps['saveBody'],
  }
  return { deps, saveNote, store }
}

const releases: Array<() => void> = []
afterEach(() => {
  while (releases.length) releases.pop()?.()
})

describe('projectTaskStatusIntoClosedBodies', () => {
  it('S16: re-projects a closed report\'s checkbox too, and leaves a report with unsaved edits to its panel', async () => {
    const report = (id: string) => ({ ...note(id, '- [ ] [Pay rent](poutine://object/task_1)') }) as unknown as NoteRecord
    const { deps, saveNote, store } = makeDeps(
      [report('report_1'), report('report_open')],
      [{ fromKind: 'report', fromId: 'report_1', toId: 'task_1' }, { fromKind: 'report', fromId: 'report_open', toId: 'task_1' }, { fromKind: 'task', fromId: 'task_2', toId: 'task_1' }],
    )
    releases.push(claimNoteCheckboxProjection('/vault', 'report_open'))
    expect(await projectTaskStatusIntoClosedBodies(task('task_1', 'done'), deps)).toEqual(['report_1'])
    expect(at(saveNote.mock.calls, 0)[0]).toBe('report')
    expect(store.get('report_1')?.body).toBe('- [x] [Pay rent](poutine://object/task_1)')
  })

  it('re-projects the checkbox of a closed note that links the changed task', async () => {
    const { deps, saveNote, store } = makeDeps(
      [note('note_1', '# Home\r\n\r\n- [ ] [Pay rent](poutine://object/task_1)\r\n- [ ] other')],
      [{ fromKind: 'note', fromId: 'note_1', toId: 'task_1' }],
    )

    const rewritten = await projectTaskStatusIntoClosedBodies(task('task_1', 'done'), deps)

    expect(rewritten).toEqual(['note_1'])
    expect(saveNote).toHaveBeenCalledTimes(1)
    expect(store.get('note_1')?.body).toBe('# Home\r\n\r\n- [x] [Pay rent](poutine://object/task_1)\r\n- [ ] other')
    // TIN6: a pure status re-projection is a mechanical write; the note keeps its updatedAt.
    expect(store.get('note_1')?.updatedAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('leaves notes already in sync, links from other kinds and open notes alone', async () => {
    const { deps, saveNote } = makeDeps(
      [note('note_sync', '- [x] [Pay rent](poutine://object/task_1)'), note('note_open', '- [ ] [Pay rent](poutine://object/task_1)')],
      [
        { fromKind: 'note', fromId: 'note_sync', toId: 'task_1' },
        { fromKind: 'routine', fromId: 'routine_1', toId: 'task_1' },
        { fromKind: 'note', fromId: 'note_open', toId: 'task_1' },
      ],
    )
    releases.push(claimNoteCheckboxProjection('/vault', 'note_open'))

    expect(await projectTaskStatusIntoClosedBodies(task('task_1', 'done'), deps)).toEqual([])
    expect(saveNote).not.toHaveBeenCalled()
  })

  it('reports failures without throwing', async () => {
    const onError = vi.fn()
    const { deps } = makeDeps([note('note_1', '- [ ] [Pay rent](poutine://object/task_1)')], [{ fromKind: 'note', fromId: 'note_1', toId: 'task_1' }])
    deps.saveBody = vi.fn(async () => { throw new Error('disk full') })
    deps.onError = onError

    await expect(projectTaskStatusIntoClosedBodies(task('task_1', 'done'), deps)).resolves.toEqual([])
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('disk full'))
  })

  it('reports a failed links read without throwing', async () => {
    const onError = vi.fn()
    const { deps, saveNote } = makeDeps([note('note_1', '- [ ] [Pay rent](poutine://object/task_1)')], [])
    deps.linksTo = async () => { throw new Error('db closed') }
    deps.onError = onError

    await expect(projectTaskStatusIntoClosedBodies(task('task_1', 'done'), deps)).resolves.toEqual([])
    expect(onError).toHaveBeenCalledWith('Unable to find notes linking task_1: db closed')
    expect(saveNote).not.toHaveBeenCalled()
  })
})

describe('claimNoteCheckboxProjection', () => {
  it('counts claims so two panels on one note both have to close', () => {
    const first = claimNoteCheckboxProjection('/vault', 'note_x')
    const second = claimNoteCheckboxProjection('/vault', 'note_x')
    first()
    expect(isNoteCheckboxProjectionClaimed('/vault', 'note_x')).toBe(true)
    second()
    expect(isNoteCheckboxProjectionClaimed('/vault', 'note_x')).toBe(false)
  })

  it('keys a claim by vault: an open note leaves the same note id in another vault to the projection', async () => {
    releases.push(claimNoteCheckboxProjection('/other-vault', 'note_1'))
    expect(isNoteCheckboxProjectionClaimed('/vault', 'note_1')).toBe(false)
    const { deps, saveNote } = makeDeps([note('note_1', '- [ ] [Pay rent](poutine://object/task_1)')], [{ fromKind: 'note', fromId: 'note_1', toId: 'task_1' }])

    expect(await projectTaskStatusIntoClosedBodies(task('task_1', 'done'), deps)).toEqual(['note_1'])
    expect(saveNote).toHaveBeenCalledTimes(1)
  })
})

describe('projectTaskNameIntoClosedBodies', () => {
  it('rewrites the link text cache and keeps updatedAt (TIN7)', async () => {
    const { deps, store } = makeDeps(
      [note('note_1', '- [ ] [Old name](poutine://object/task_1)')],
      [{ fromKind: 'note', fromId: 'note_1', toId: 'task_1' }],
    )
    expect(await projectTaskNameIntoClosedBodies({ id: 'task_1', name: 'Pay rent' }, deps)).toEqual(['note_1'])
    expect(store.get('note_1')?.body).toBe('- [ ] [Pay rent](poutine://object/task_1)')
    expect(store.get('note_1')?.updatedAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('leaves an open note to its panel', async () => {
    const { deps, saveNote } = makeDeps(
      [note('note_1', '- [ ] [Old name](poutine://object/task_1)')],
      [{ fromKind: 'note', fromId: 'note_1', toId: 'task_1' }],
    )
    releases.push(claimNoteCheckboxProjection('/vault', 'note_1'))
    expect(await projectTaskNameIntoClosedBodies({ id: 'task_1', name: 'Pay rent' }, deps)).toEqual([])
    expect(saveNote).not.toHaveBeenCalled()
  })
})

describe('reconcileNoteCheckboxNames', () => {
  const line = (name: string, id = 'task_1') => `- [ ] [${name}](poutine://object/${id})`
  const bodyChange = (before: string, after: string) => ({ kind: 'note', id: 'note_1', field: 'body', before, after })

  it('renames the task from a changed row and lets a same-batch task rename win', async () => {
    const files = new Map<string, TaskRecord>([['task_1', task('task_1', 'open')]])
    const saveTask = vi.fn(async (_previous: TaskRecord, next: TaskRecord) => { files.set(next.id, next) })
    const { deps } = makeDeps([], [])
    deps.loadTask = async (id) => files.get(id) ?? null
    deps.saveTask = saveTask
    const ownerDeps = deps
    await reconcileNoteCheckboxNames([bodyChange(line('Pay rent'), line('Pay the rent'))], ownerDeps)
    expect(saveTask).toHaveBeenCalledTimes(1)
    expect(at(saveTask.mock.calls, 0)[1]).toMatchObject({ id: 'task_1', name: 'Pay the rent' })

    saveTask.mockClear()
    await reconcileNoteCheckboxNames([
      { kind: 'task', id: 'task_1', field: 'name', before: 'Pay rent', after: 'From the task' },
      bodyChange(line('Pay rent'), line('From the note')),
    ], ownerDeps)
    expect(saveTask).not.toHaveBeenCalled()
  })
})

describe('reactToIndexTransitions', () => {
  it('S16: projects every status change once, whichever window wrote it, and never a new task', async () => {
    const { deps, saveNote } = makeDeps(
      [note('note_1', '- [ ] [Pay rent](poutine://object/task_1)')],
      [{ fromKind: 'note', fromId: 'note_1', toId: 'task_1' }],
    )
    await reactToIndexTransitions([{ kind: 'task', id: 'task_1', field: 'status', before: '', after: 'done' }], deps)
    expect(saveNote).not.toHaveBeenCalled()
    await reactToIndexTransitions([{ kind: 'task', id: 'task_1', field: 'status', before: 'open', after: 'done' }], deps)
    expect(saveNote).toHaveBeenCalledTimes(1)
  })
})

describe('reconcileNoteCheckboxTicks (TIN1: a tick counts wherever it was made)', () => {
  const box = (checked: boolean, id = 'task_1', title = 'Pay rent') => `- [${checked ? 'x' : ' '}] [${title}](poutine://object/${id})`
  const bodyChange = (id: string, before: string, after: string, kind = 'note') => ({ kind, id, field: 'body', before, after })

  function owner(tasks: TaskRecord[], notes: NoteRecord[] = []) {
    const files = new Map(tasks.map((record) => [record.id, record]))
    const saveTask = vi.fn(async (_previous: TaskRecord, next: TaskRecord) => {
      files.set(next.id, next)
    })
    const onDeadTaskLink = vi.fn()
    const { deps, store, saveNote } = makeDeps(notes, [])
    deps.loadTask = async (id) => files.get(id) ?? null
    deps.saveTask = saveTask
    deps.onDeadTaskLink = onDeadTaskLink
    return { deps, files, saveTask, onDeadTaskLink, store, saveNote }
  }

  /** A device-local storage two windows (or a window before and after a reload) share. */
  function sharedStorage() {
    const items = new Map<string, string>()
    return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value) } }
  }

  it.each([
    // The same batch shape for every source: the index reports the note's previous and new body.
    ['an external edit (another app, iOS Files)', [bodyChange('note_1', box(false), box(true))]],
    ['a sync merge', [bodyChange('note_1', `# Merged\n${box(false)}`, `# Merged\n${box(true)}\nfrom the peer`)]],
    ['an agent update_object / append_note', [bodyChange('note_1', box(false), `${box(true)}\n\nAppended by the agent.`)]],
    // J3-1: the task is linked twice and the SECOND line is ticked.
    ['the second of two linked lines', [bodyChange('note_1', `${box(false)}\n${box(false)}`, `${box(false)}\n${box(true)}`)]],
  ])('patches the task from its file for %s', async (_source, transitions) => {
    const full = { ...task('task_1', 'open'), sourcePaperId: 'paper_1', sourceQuoteText: 'quoted' } as TaskRecord
    const { deps, saveTask } = owner([full])
    await reconcileNoteCheckboxTicks(transitions, deps)
    expect(saveTask).toHaveBeenCalledTimes(1)
    expect(at(saveTask.mock.calls, 0)[0]).toBe(full)
    expect(at(saveTask.mock.calls, 0)[1]).toMatchObject({ id: 'task_1', status: 'done', sourcePaperId: 'paper_1', sourceQuoteText: 'quoted' })
  })

  it('patches a task once when several notes tick it in one batch, and never when they disagree', async () => {
    const { deps, saveTask } = owner([task('task_1', 'open'), task('task_2', 'done')])
    await reconcileNoteCheckboxTicks([
      bodyChange('note_1', box(false), box(true)),
      bodyChange('note_2', box(false), box(true)),
      bodyChange('note_1', box(true, 'task_2'), box(false, 'task_2')),
      bodyChange('note_3', box(false, 'task_2'), box(true, 'task_2')),
    ], deps)
    expect(saveTask.mock.calls.map((call) => [call[1].id, call[1].status])).toEqual([['task_1', 'done']])
  })

  it('lets a task status transition of the same batch win over a ticked line', async () => {
    const { deps, saveTask } = owner([task('task_1', 'open')])
    await reconcileNoteCheckboxTicks([
      { kind: 'task', id: 'task_1', field: 'status', before: 'done', after: 'open' },
      bodyChange('note_1', box(false), box(true)),
    ], deps)
    expect(saveTask).not.toHaveBeenCalled()
  })

  it('does not revert a status changed elsewhere when other text is edited, and skips a task already there', async () => {
    const { deps, saveTask } = owner([task('task_1', 'done'), task('task_2', 'done')])
    await reconcileNoteCheckboxTicks([
      bodyChange('note_1', `${box(false)}\nNotes`, `${box(false)}\nNotes and more`),
      bodyChange('note_2', box(false, 'task_2'), box(true, 'task_2')),
    ], deps)
    expect(saveTask).not.toHaveBeenCalled()
  })

  it('check then uncheck restores the status the task had before it was checked', async () => {
    const { deps, files } = owner([task('task_1', 'new')])
    await reconcileNoteCheckboxTicks([bodyChange('note_1', box(false), box(true))], deps)
    expect(files.get('task_1')?.status).toBe('done')
    await reconcileNoteCheckboxTicks([bodyChange('note_1', box(true), box(false))], deps)
    expect(files.get('task_1')?.status).toBe('new')
  })

  it('S27: the status before a check is the task\'s own field, so an uncheck on another device restores it', async () => {
    const { deps, files } = owner([task('task_1', 'skipped')])
    await reconcileNoteCheckboxTicks([bodyChange('note_1', box(false), box(true))], deps)
    expect(files.get('task_1')).toMatchObject({ status: 'done', statusBeforeCheck: 'skipped' })
    // Another device: the task file arrives by sync, with nothing of this device's memory.
    const other = owner([files.get('task_1') as TaskRecord])
    await reconcileNoteCheckboxTicks([bodyChange('note_1', box(true), box(false))], other.deps)
    expect(other.files.get('task_1')?.status).toBe('skipped')
    expect(other.files.get('task_1')?.statusBeforeCheck).toBeUndefined()
  })

  it('S27: a task reopened and finished another way between the check and the uncheck reopens as open, not as its status before the check', async () => {
    const { deps, files } = owner([task('task_1', 'skipped')])
    await reconcileNoteCheckboxTicks([bodyChange('note_1', box(false), box(true))], deps)
    expect(files.get('task_1')).toMatchObject({ status: 'done', statusBeforeCheck: 'skipped' })
    // Its panel (or another device) reopens it and finishes it again: each save goes through the file.
    for (const status of ['open', 'done'] as const) {
      const text = serializeWorkspaceObject('task', { ...files.get('task_1') as TaskRecord, status, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' }, { preserveUnknownFrom: null })
      files.set('task_1', parseWorkspaceObjectForKind(text, 'task') as TaskRecord)
    }
    await reconcileNoteCheckboxTicks([bodyChange('note_1', box(true), box(false))], deps)
    expect(files.get('task_1')?.status).toBe('open')
    expect(files.get('task_1')?.statusBeforeCheck).toBeUndefined()
  })

  it('S27: two windows of one vault get the same batch and the tick is saved once', async () => {
    const storage = sharedStorage()
    const { deps, files, saveTask } = owner([task('task_1', 'open')])
    const lease = (holderId: string) => createRoutineRunLease('/vault', { api: null, storage, deviceId: 'device_a', holderId, purpose: 'note-checkbox-ticks' })
    // Each window runs its own copy of this module (its own queues and memory).
    const windowModule = async () => {
      vi.resetModules()
      return import('./noteCheckboxProjection')
    }
    const [first, second] = [await windowModule(), await windowModule()]
    expect(first).not.toBe(second)
    const windows = [first.createNoteCheckboxReconciler('/vault', lease('window_1')), second.createNoteCheckboxReconciler('/vault', lease('window_2'))]
    const batch = [bodyChange('note_1', box(false), box(true))]
    await Promise.all(windows.map((window) => window.react(batch, deps)))
    expect(saveTask).toHaveBeenCalledTimes(1)
    expect(files.get('task_1')?.status).toBe('done')
    // The holder leaves the vault: the other window takes the next batch.
    await at(windows, 0).dispose()
    await at(windows, 1).react([bodyChange('note_1', box(true), box(false))], deps)
    expect(saveTask).toHaveBeenCalledTimes(2)
    expect(files.get('task_1')?.status).toBe('open')
  })

  /** The vault's windows' handoff channel, in memory. */
  function handoffBus() {
    const listeners = new Set<(message: NoteCheckboxHandoffMessage) => void>()
    const channel = (): NoteCheckboxHandoffChannel => {
      const own = new Set<(message: NoteCheckboxHandoffMessage) => void>()
      return {
        post: (message) => { for (const listener of listeners) if (!own.has(listener)) listener(message) },
        subscribe: (listener) => { own.add(listener); listeners.add(listener); return () => { listeners.delete(listener) } },
      }
    }
    return channel
  }

  it('S16: a batch only the closing holder got is applied by the window that takes the lease, and an applied one never again', async () => {
    const storage = sharedStorage()
    const bus = handoffBus()
    const { deps, files, saveTask } = owner([task('task_1', 'open'), task('task_2', 'open')])
    const lease = (holderId: string) => createRoutineRunLease('/vault', { api: null, storage, deviceId: 'device_a', holderId, purpose: 'note-checkbox-ticks' })
    const holder = createNoteCheckboxReconciler('/vault', lease('window_1'), bus())
    const other = createNoteCheckboxReconciler('/vault', lease('window_2'), bus())
    // Both get the first batch: the holder applies it and says so, the other forgets it.
    const first = [bodyChange('note_1', box(false), box(true))]
    await holder.react(first, deps)
    await other.react(first, deps)
    expect(saveTask).toHaveBeenCalledTimes(1)
    // The second batch reaches the other window while the holder closes without applying it.
    await other.react([bodyChange('note_2', box(false, 'task_2'), box(true, 'task_2'))], deps)
    expect(files.get('task_2')?.status).toBe('open')
    registerNoteCheckboxProjectionDeps(() => deps)
    await holder.dispose()
    await vi.waitFor(() => expect(files.get('task_2')?.status).toBe('done'))
    expect(saveTask).toHaveBeenCalledTimes(2)
    expect(files.get('task_1')?.status).toBe('done')
    await other.dispose()
  })

  it('S16: dispose waits for the batch in hand before another window may take the lease', async () => {
    const storage = sharedStorage()
    const { deps, saveTask } = owner([task('task_1', 'open')])
    let finish: () => void = () => undefined
    const slowDeps = { ...deps, saveTask: vi.fn(async (previous: TaskRecord, next: TaskRecord) => { await new Promise<void>((resolve) => { finish = resolve }); await saveTask(previous, next) }) }
    const lease = (holderId: string) => createRoutineRunLease('/vault', { api: null, storage, deviceId: 'device_a', holderId, purpose: 'note-checkbox-ticks' })
    const holder = createNoteCheckboxReconciler('/vault', lease('window_1'), null)
    const reacting = holder.react([bodyChange('note_1', box(false), box(true))], slowDeps)
    let released = false
    const disposing = holder.dispose().then(() => { released = true })
    await vi.waitFor(() => expect(slowDeps.saveTask).toHaveBeenCalled())
    expect(released).toBe(false)
    expect(await lease('window_2').acquire()).toBe(false)
    finish()
    await Promise.all([reacting, disposing])
    expect(saveTask).toHaveBeenCalledTimes(1)
    expect(await lease('window_2').acquire()).toBe(true)
  })

  it('S27: lines of one task flipped both ways in one edit follow the task again, and the task is left alone', async () => {
    const flipped = `${box(false)}\n${box(true)}`
    const { deps, saveTask, store } = owner([task('task_1', 'done')], [note('note_1', flipped)])
    await reconcileNoteCheckboxTicks([bodyChange('note_1', `${box(true)}\n${box(false)}`, flipped)], deps)
    expect(saveTask).not.toHaveBeenCalled()
    expect(store.get('note_1')?.body).toBe(`${box(true)}\n${box(true)}`)
  })

  it('S27: a tick in a report body patches its task, and a tick on a deleted task there is reported', async () => {
    const { deps, files, onDeadTaskLink } = owner([task('task_1', 'open')])
    await reconcileNoteCheckboxTicks([
      bodyChange('report_1', box(false), box(true), 'report'),
      bodyChange('report_1', box(false, 'task_gone'), box(true, 'task_gone'), 'report'),
    ], deps)
    expect(files.get('task_1')?.status).toBe('done')
    expect(onDeadTaskLink).toHaveBeenCalledWith({ vaultPath: '/vault', bodyKind: 'report', bodyId: 'report_1', taskId: 'task_gone' })
  })

  it('TIN5: a tick on a deleted task is reported, never silent', async () => {
    const { deps, saveTask, onDeadTaskLink } = owner([])
    await reconcileNoteCheckboxTicks([bodyChange('note_1', box(false, 'task_gone'), box(true, 'task_gone'))], deps)
    expect(saveTask).not.toHaveBeenCalled()
    expect(onDeadTaskLink).toHaveBeenCalledWith({ vaultPath: '/vault', bodyKind: 'note', bodyId: 'note_1', taskId: 'task_gone' })
  })

  it('TIN5: Make plain checkbox rewrites a closed note from its file', async () => {
    const { deps, store } = makeDeps([note('note_1', `${box(true, 'task_gone')}\n${box(false, 'task_kept', 'Other')}`)], [])
    registerNoteCheckboxProjectionDeps(() => deps)
    expect(await makePlainNoteCheckbox({ vaultPath: '/vault', bodyKind: 'note', bodyId: 'note_1', taskId: 'task_gone' })).toBe(true)
    expect(store.get('note_1')?.body).toBe(`- [x] Pay rent\n${box(false, 'task_kept', 'Other')}`)
    registerNoteCheckboxProjectionDeps(() => null)
  })
})
