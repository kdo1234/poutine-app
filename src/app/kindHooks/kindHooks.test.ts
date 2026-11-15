import { describe, expect, it, vi } from 'vitest'
import { objectKinds } from '../../domain/objectKindConfig'
import { pendingSavesSettled } from '../pendingSaves'
import { bindAppHooks, boundHook, boundHookIfDeclared, kindHook } from './kindHooks'
import { appHooks } from './appHooks.generated'
import type { HookRegistry, KindActions, ShellHookContext } from './kindHooks'
// The compile-only proofs are checked by tsc; this keeps them reachable for knip.
import type * as _proofs from './tests/kindHooks.proof'

export type KindHookProofs = typeof _proofs

describe('kind hook helpers (p2-hooks)', () => {
  const shell = { workspaceReady: true } as unknown as ShellHookContext

  it('binds every declared hook with the context last, and a plain kind has none', () => {
    const merge = vi.fn(async () => {})
    const registry = { ...appHooks, person: { ...appHooks.person, mergeObjects: merge } } as unknown as HookRegistry<'app'>
    const actions = bindAppHooks(registry, shell, () => ({}))
    void actions.person.mergeObjects(['a', 'b'])
    expect(merge).toHaveBeenCalledWith(['a', 'b'], shell)
    expect(Object.keys(actions.learnday)).toEqual([])  // no defaults given: nothing
    expect(Object.keys(actions.task).sort()).toEqual(['afterPersist', 'cloneDraft', 'createObject', 'isValid', 'mergeObjects', 'planDelete', 'prepareSave', 'requestExtras', 'taskCreateAndRemoveSuggestion', 'taskCreateFromChatMessage', 'taskCreateFromChecklist', 'taskCreateFromSuggestion', 'taskWithNoteCreateFromChatMessage', 'tasksCreateFromChatSuggestions'])
  })

  it('bindAppHooks gives every kind its defaults, and a declared hook wins', () => {
    const fallback = vi.fn()
    const own = vi.fn()
    const defaults = () => ({ createObject: fallback })
    const actions = bindAppHooks({ ...appHooks, person: { ...appHooks.person, createObject: own } } as unknown as HookRegistry<'app'>, shell, defaults)
    actions.learnday.createObject(undefined)
    expect(fallback).toHaveBeenCalledTimes(1)
    actions.person.createObject(undefined)
    expect(own).toHaveBeenCalledTimes(1)
    expect(fallback).toHaveBeenCalledTimes(1)
  })

  it('the shell is the last argument', () => {
    const create = vi.fn()
    const actions = bindAppHooks({ ...appHooks, task: { ...appHooks.task, createObject: create } } as unknown as HookRegistry<'app'>, shell, () => ({}))
    actions.task.createObject({ display: 'a' })
    expect(create).toHaveBeenCalledWith({ display: 'a' }, shell)
  })

  it('reaches the same function by the helper as by the direct path', () => {
    const actions: KindActions = bindAppHooks(appHooks, shell, () => ({}))
    expect(boundHook(actions, 'task', 'cloneDraft')).toBe(actions.task.cloneDraft)
    expect(boundHookIfDeclared(actions, 'learnday', 'mergeObjects')).toBeUndefined()
    expect(boundHookIfDeclared(actions, 'person', 'mergeObjects')).toBe(actions.person.mergeObjects)
    expect(kindHook(appHooks, 'task', 'cloneDraft')).toBe(appHooks.task.cloneDraft)
  })

  it("extras are spread onto the kind's actions, built once per bind", () => {
    const extra = vi.fn()
    const extras = vi.fn(() => ({ extraFn: extra }))
    const registry = { ...appHooks, person: { ...appHooks.person, extras } } as unknown as HookRegistry<'app'>
    const actions = bindAppHooks(registry, shell, () => ({}))
    expect(extras).toHaveBeenCalledTimes(1)
    expect(extras).toHaveBeenCalledWith(shell)
    expect((actions.person as unknown as { extraFn: unknown }).extraFn).toBe(extra)
    expect(Object.keys(actions.person)).not.toContain('extras')
  })

  it('a kind with no extras has only its hooks', () => {
    const actions = bindAppHooks(appHooks, shell, () => ({}))
    expect(Object.keys(actions.person)).not.toContain('extras')
    expect(Object.keys(actions.team).sort()).toEqual(Object.keys(appHooks.team).sort())
  })
})

const flushIsDone = async () => {
  let done = false
  void (async () => { await pendingSavesSettled(); done = true })()
  await new Promise((resolve) => setTimeout(resolve, 0))
  return done
}

describe('bindAppHooks tracks saves by key', () => {
  const registry = Object.fromEntries(objectKinds.map((kind) => [kind, {}])) as unknown as HookRegistry<'app'>
  const shell = { s: 1 } as unknown as ShellHookContext

  it('an async save holds a flush until it settles, on every kind', async () => {
    let release: (value: boolean) => void = () => undefined
    const actions = bindAppHooks(registry, shell, () => ({ save: () => new Promise<boolean>((resolve) => { release = resolve }) }))
    for (const kind of objectKinds) {
      expect(await flushIsDone()).toBe(true)
      void (actions[kind].save as (arg: unknown) => unknown)({ id: kind })
      expect(await flushIsDone()).toBe(false)
      release(true)
      await pendingSavesSettled()
    }
  })

  it.each([['createObject', true], ['cloneDraft', true], ['mergeObjects', false]])('an async %s holds a flush: %s (a merge tracks its part after the answer, inside the orchestrator)', async (name, tracked) => {
    let release: () => void = () => undefined
    const actions = bindAppHooks(registry, shell, () => ({ [name]: () => new Promise<void>((resolve) => { release = resolve }) }))
    void (actions.task[name as 'cloneDraft'] as (arg: unknown) => unknown)({ id: 'task_a' })
    expect(await flushIsDone()).toBe(!tracked)
    release()
    await pendingSavesSettled()
  })

  it('a sync save returns its answer unchanged and holds nothing', async () => {
    const actions = bindAppHooks(registry, shell, () => ({ save: () => true }))
    expect((actions.team.save as (arg: unknown) => unknown)({})).toBe(true)
    expect(await flushIsDone()).toBe(true)
  })

  it('a hook that is not a save holds nothing', async () => {
    const actions = bindAppHooks(registry, shell, () => ({ other: () => new Promise(() => undefined) }))
    void (actions.team as unknown as { other: () => unknown }).other()
    expect(await flushIsDone()).toBe(true)
  })

  it('a rejected save releases the flush and still rejects', async () => {
    const actions = bindAppHooks(registry, shell, () => ({ save: () => Promise.reject(new Error('no')) }))
    await expect((actions.team.save as (arg: unknown) => Promise<unknown>)({})).rejects.toThrow('no')
    expect(await flushIsDone()).toBe(true)
  })
})
