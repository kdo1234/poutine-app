import { describe, expect, it, vi } from 'vitest'
import { actionNotApplicable, createActionRegistry, type ActionTarget } from './actionRegistry'

const panel: ActionTarget = { kind: 'panel', panelId: 'p2' }

function setup() {
  const notify = vi.fn()
  return { notify, registry: createActionRegistry({ notify }) }
}

describe('actionRegistry', () => {
  it('runs the registered handler with the explicit target and args', async () => {
    const { registry } = setup()
    const handler = vi.fn()
    registry.register('nav.open-list', handler)
    expect(await registry.run('nav.open-list', panel, { a: 1 })).toEqual({ status: 'ran' })
    expect(handler).toHaveBeenCalledWith(panel, { a: 1 })
  })

  it('awaits an async handler', async () => {
    const { registry } = setup()
    let done = false
    registry.register('nav.open-list', async () => {
      await Promise.resolve()
      done = true
    })
    await registry.run('nav.open-list', panel)
    expect(done).toBe(true)
  })

  it('the remover clears the id so it can register again, and a stale remover leaves a new owner', async () => {
    const { registry } = setup()
    const remove = registry.register('nav.open-list', vi.fn())
    remove()
    expect(await registry.run('nav.open-list', panel)).toEqual({ status: 'not-applicable' })
    const second = vi.fn()
    registry.register('nav.open-list', second)
    remove()
    await registry.run('nav.open-list', panel)
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('a second live owner for an id throws and keeps the first', async () => {
    const { registry } = setup()
    const first = vi.fn()
    registry.register('nav.open-list', first)
    expect(() => registry.register('nav.open-list', vi.fn())).toThrow(/already has an owner/)
    await registry.run('nav.open-list', panel)
    expect(first).toHaveBeenCalledTimes(1)
  })

  it('is not-applicable with no owner or when the handler declines, and never notifies', async () => {
    const { registry, notify } = setup()
    expect(await registry.run('nav.open-eval', { kind: 'none' })).toEqual({ status: 'not-applicable' })
    registry.register('nav.open-eval', () => actionNotApplicable)
    expect(await registry.run('nav.open-eval', { kind: 'none' })).toEqual({ status: 'not-applicable' })
    expect(notify).not.toHaveBeenCalled()
  })

  it.each([
    ['throws', () => { throw new Error('boom') }],
    ['rejects', () => Promise.reject(new Error('boom'))],
  ])('a handler that %s notifies once and reports failed', async (_name, handler) => {
    const { registry, notify } = setup()
    registry.register('nav.open-browser', handler)
    const outcome = await registry.run('nav.open-browser', { kind: 'none' })
    expect(outcome.status).toBe('failed')
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0]?.[0]).toEqual(new Error('boom'))
  })

  it('a binding owner is read by bindingFor, run by run, and removed with its remover', async () => {
    const { registry } = setup()
    const run = vi.fn()
    const remove = registry.registerBinding('menu.close', (target) => (target.kind === 'panel' ? { run, active: true } : null))
    expect(registry.bindingFor('menu.close', panel)?.active).toBe(true)
    expect(registry.bindingFor('menu.close', { kind: 'none' })).toBeNull()
    expect(await registry.run('menu.close', panel)).toEqual({ status: 'ran' })
    expect(run).toHaveBeenCalledTimes(1)
    expect(await registry.run('menu.close', { kind: 'none' })).toEqual({ status: 'not-applicable' })
    expect(() => registry.registerBinding('menu.close', () => null)).toThrow('already has an owner')
    remove()
    expect(registry.bindingFor('menu.close', panel)).toBeNull()
  })
})
