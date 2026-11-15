import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import { objectKinds } from '../domain/objectKindConfig'
import { buildRecordOrchestratorsFromFlat, type RecordOrchestratorsFlatArgs } from './buildRecordOrchestrators'
import { appHooks } from './kindHooks/appHooks.generated'
import { TRACKED_WRITE_HOOKS, bindAppHooks, type HookRegistry, type ShellHookContext } from './kindHooks/kindHooks'
import { defaultAppHooks } from './kindHooks/kindDefaults'
import { pendingSavesSettled } from './pendingSaves'

// Plan 59 (A2-2, E12): which of the real kind actions are tracked as saves, so quit, a vault switch and a sync wait for them.
// The actions are the real ones (`buildRecordOrchestratorsFromFlat`) over a context whose every property is a stub; nothing runs.
// `CFG_GOLDEN_UPDATE=1` rewrites tests/fixtures/cfg-golden/tracked-saves.json.
const update = process.env.CFG_GOLDEN_UPDATE === '1'
const jsonPath = `${import.meta.dirname}/../../tests/fixtures/cfg-golden/tracked-saves.json`

// A plain object, not a Proxy: the shell spreads it. `records` is read at build time; every other member is read inside closures.
const stubs = { records: Object.fromEntries(objectKinds.map((kind) => [kind, []])), readModelView: { state: (_key: string, fallback: unknown) => fallback } } as unknown as RecordOrchestratorsFlatArgs
const actions = buildRecordOrchestratorsFromFlat(stubs).kindActions
const tracked = objectKinds.flatMap((kind) => Object.keys(actions[kind]).filter((name) => TRACKED_WRITE_HOOKS.has(name)).map((name) => `${kind}.${name}`)).sort()

describe('the tracked saves of the kind actions', () => {
  it('lists the tracked saves by hook key, as committed', () => {
    const text = `${JSON.stringify({ tracked }, null, 2)}\n`
    if (update) {
      mkdirSync(dirname(jsonPath), { recursive: true })
      writeFileSync(jsonPath, text)
    }
    const recorded = JSON.parse(readFileSync(jsonPath, 'utf8')) as { tracked: string[] }
    const recordedKinds = new Set(recorded.tracked.map((entry) => entry.split('.')[0] ?? ''))
    // A kind the golden does not name yet may add tracked saves. A change to a kind the golden names still fails.
    expect(tracked.filter((entry) => recordedKinds.has(entry.split('.')[0] ?? ''))).toEqual(recorded.tracked)
  })

  it.each(tracked)('%s: a flush waits for it until it is dispatched', async (entry) => {
    const [kind, hook] = entry.split('.')
    if (!kind || !hook) throw new Error(`bad entry ${entry}`)
    let release: () => void = () => undefined
    const pending = new Promise<void>((resolve) => { release = resolve })
    const registry = { ...appHooks, [kind]: { ...appHooks[kind as keyof typeof appHooks], [hook]: () => pending } } as unknown as HookRegistry<'app'>
    const bound = bindAppHooks(registry, {} as unknown as ShellHookContext, defaultAppHooks)
    const call = (bound as unknown as Record<string, Record<string, () => unknown>>)[kind]?.[hook]
    if (!call) throw new Error(`no ${entry}`)
    call()
    let settled = false
    void pendingSavesSettled().then(() => { settled = true })
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)
    release()
    await pendingSavesSettled()
    expect(settled).toBe(true)
  })
})

describe('save-like kind actions that are not tracked (E12)', () => {
  it('lists them, so a new save-named hook that a quit would not wait for shows up in review', () => {
    const untracked = objectKinds.flatMap((kind) => Object.keys(actions[kind]).filter((name) => /save/iu.test(name) && !TRACKED_WRITE_HOOKS.has(name)).map((name) => `${kind}.${name}`)).sort()
    expect(untracked).toEqual([
      // pure steps inside a tracked save (prepareSave, saveErrorEntry), and the two panel routes that end in a tracked save
      // (project: saveProjectRecord; person: persistPersonRenameBatch)
      'card.prepareSave',
      'note.prepareSave',
      'paper.prepareSave',
      'paper.saveErrorEntry',
      'person.saveRoute',
      'project.prepareSave',
      'project.saveRoute',
      'report.saveErrorEntry',
      'routine.prepareSave',
      'routine.saveErrorEntry',
      'source.prepareSave',
      'task.prepareSave',
      'transcript.prepareSave',
    ])
  })
})
