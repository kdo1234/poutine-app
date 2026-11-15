import { describe, expect, it, vi } from 'vitest'
import { makeKindActionForwarders } from './kindActionForwarders'
import type { KindActions } from './kindHooks'

type Ref = { current: KindActions | null }
const bound = (createObject: () => void) => ({ task: { createObject } }) as unknown as KindActions

describe('kind action forwarders', () => {
  it('a call before bind throws, naming the hook', () => {
    const ref: Ref = { current: null }
    const actions = makeKindActionForwarders(() => ref.current)
    expect(() => actions.task.createObject(undefined)).toThrow('kindActions.task.createObject is not bound')
  })

  it('a call after bind reaches the bound hook', () => {
    const create = vi.fn()
    const ref: Ref = { current: bound(create) }
    makeKindActionForwarders(() => ref.current).task.createObject({ display: 'x' })
    expect(create).toHaveBeenCalledWith({ display: 'x' })
  })

  it('a later bind is seen by an earlier forwarder', () => {
    const ref: Ref = { current: null }
    const create = vi.fn()
    const actions = makeKindActionForwarders(() => ref.current)
    const early = actions.task.createObject
    ref.current = bound(create)
    early(undefined)
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('an extra reaches through the forwarder', () => {
    const extra = vi.fn()
    const ref: Ref = { current: { task: { taskCreateFromChecklist: extra } } as unknown as KindActions }
    makeKindActionForwarders(() => ref.current).task.taskCreateFromChecklist({ title: 'x' } as never)
    expect(extra).toHaveBeenCalledWith({ title: 'x' })
  })
})
