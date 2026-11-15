import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createMenuActionRegistry, useMenuActionRegistry, useRegisterMenuActions } from './menuActionRegistryModel'

describe('menu action registry model', () => {
  it('looks up the registered provider, and a removed one no longer answers', () => {
    const registry = createMenuActionRegistry()
    const run = vi.fn()
    const remove = registry.register('close', (target) => (target.id === 'a' ? { run } : null))
    expect(registry.lookup('close', { id: 'a' })?.run).toBe(run)
    expect(registry.lookup('close', { id: 'b' })).toBeNull()
    remove()
    expect(registry.lookup('close', { id: 'a' })).toBeNull()
  })

  it('gives a panel rendered alone one empty registry that stays the same across renders', () => {
    const { result, rerender } = renderHook(() => useMenuActionRegistry())
    const first = result.current
    rerender()
    expect(result.current).toBe(first)
    expect(first.lookup('close', { id: 'a' })).toBeNull()
  })

  it('registers a feature\'s handlers while mounted and reads the latest provider at lookup', () => {
    const registry = createMenuActionRegistry()
    const first = vi.fn()
    const second = vi.fn()
    const { rerender, unmount } = renderHook(({ run }) => useRegisterMenuActions(registry, { close: () => ({ run }) }), { initialProps: { run: first } })
    rerender({ run: second })
    registry.lookup('close', { id: 'a' })?.run()
    expect(second).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()
    unmount()
    expect(registry.lookup('close', { id: 'a' })).toBeNull()
  })
})
