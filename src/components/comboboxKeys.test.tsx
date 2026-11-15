import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { applyComboboxFieldAttributes, typeAheadMatch, useComboboxKeys, verticalArrowStep, type ComboboxKeysOptions } from './comboboxKeys'

const rows = ['Alpha', 'Beta', 'Bravo', 'Gamma']

function key(name: string, extra: Record<string, unknown> = {}) {
  return { key: name, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...extra }
}

function useRows(options: Partial<ComboboxKeysOptions<string>> = {}) {
  return useComboboxKeys<string>({ items: rows, open: true, onChoose: vi.fn(), ...options })
}

describe('combobox keyboard owner (B6)', () => {
  it('moves with wrapping arrows and Home/End and names the highlighted option as the active descendant', () => {
    const { result } = renderHook(() => useRows())
    expect(result.current.highlightedIndex).toBe(0)
    act(() => { result.current.onKeyDown(key('End')) })
    expect(result.current.highlightedIndex).toBe(3)
    act(() => { result.current.onKeyDown(key('ArrowDown')) })
    expect(result.current.highlightedIndex).toBe(0)
    act(() => { result.current.onKeyDown(key('ArrowUp')) })
    expect(result.current.highlightedIndex).toBe(3)
    act(() => { result.current.onKeyDown(key('Home')) })
    expect(result.current.highlightedIndex).toBe(0)
    const { fieldProps, listbox } = result.current
    expect(fieldProps).toMatchObject({ role: 'combobox', 'aria-expanded': true, 'aria-controls': listbox.id, 'aria-autocomplete': 'list' })
    expect(fieldProps['aria-activedescendant']).toBe(listbox.optionProps(0).id)
    expect(listbox.optionProps(0)).toMatchObject({ role: 'option', 'aria-selected': true, tabIndex: -1 })
    expect(listbox.optionProps(1)['aria-selected']).toBe(false)
  })

  it('chooses on Alt-Enter only when altChooses is set, passing the key', () => {
    const onChoose = vi.fn()
    const { result } = renderHook(() => useRows({ onChoose, altChooses: true }))
    const alt = key('Enter', { altKey: true })
    expect(result.current.onKeyDown(alt)).toBe(true)
    expect(onChoose).toHaveBeenCalledTimes(1)
    expect(onChoose).toHaveBeenLastCalledWith('Alpha', alt)
  })

  it('chooses on Enter (passing the key, so Cmd-Enter can open elsewhere) and on Tab, and leaves Shift and modified keys to the field', () => {
    const onChoose = vi.fn()
    const { result } = renderHook(() => useRows({ onChoose }))
    const meta = key('Enter', { metaKey: true })
    expect(result.current.onKeyDown(meta)).toBe(true)
    expect(onChoose).toHaveBeenLastCalledWith('Alpha', meta)
    expect(meta.preventDefault).toHaveBeenCalled()
    expect(result.current.onKeyDown(key('Tab'))).toBe(true)
    expect(onChoose).toHaveBeenCalledTimes(2)
    for (const passed of [key('Enter', { shiftKey: true }), key('Enter', { altKey: true }), key('Tab', { shiftKey: true }), key('ArrowDown', { shiftKey: true }), key('End', { metaKey: true }), key('Enter', { isComposing: true }), key('Escape'), key('a')]) {
      expect(result.current.onKeyDown(passed)).toBe(false)
      expect(passed.preventDefault).not.toHaveBeenCalled()
    }
    expect(onChoose).toHaveBeenCalledTimes(2)
  })

  it('keeps Tab for focus when told, and closes on Escape only for a caller that owns it', () => {
    const onChoose = vi.fn()
    const onClose = vi.fn()
    const { result } = renderHook(() => useRows({ onChoose, onClose, tabChooses: false }))
    expect(result.current.onKeyDown(key('Tab'))).toBe(false)
    expect(result.current.onKeyDown(key('Escape'))).toBe(true)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onChoose).not.toHaveBeenCalled()
  })

  it('with manual selection highlights nothing until an arrow, so Enter keeps the typed text', () => {
    const onChoose = vi.fn()
    const { result } = renderHook(() => useRows({ onChoose, highlight: 'none' }))
    expect(result.current.highlightedIndex).toBe(-1)
    expect(result.current.fieldProps['aria-activedescendant']).toBeUndefined()
    expect(result.current.onKeyDown(key('Enter'))).toBe(false)
    act(() => { result.current.onKeyDown(key('ArrowUp')) })
    expect(result.current.highlightedIndex).toBe(3)
    act(() => { result.current.onKeyDown(key('Enter')) })
    expect(onChoose).toHaveBeenCalledWith('Gamma', expect.objectContaining({ key: 'Enter' }))
  })

  it('opens a closed list on an arrow for a caller that asks, and otherwise lets every key through', () => {
    const onOpen = vi.fn()
    const closed = renderHook(() => useRows({ open: false }))
    expect(closed.result.current.onKeyDown(key('ArrowDown'))).toBe(false)
    expect(closed.result.current.fieldProps['aria-expanded']).toBe(false)
    const { result, rerender } = renderHook(({ open }) => useRows({ open, onOpen, highlight: 'none' }), { initialProps: { open: false } })
    act(() => { result.current.onKeyDown(key('ArrowUp')) })
    expect(onOpen).toHaveBeenCalledTimes(1)
    rerender({ open: true })
    expect(result.current.highlightedIndex).toBe(3)
  })

  it('starts the highlight again when the rows answer a new query', () => {
    const { result, rerender } = renderHook(({ query }) => useRows({ resetKey: query }), { initialProps: { query: 'a' } })
    act(() => { result.current.onKeyDown(key('ArrowDown')) })
    expect(result.current.highlightedIndex).toBe(1)
    rerender({ query: 'al' })
    expect(result.current.highlightedIndex).toBe(0)
  })

  it('moves a select-only combobox by type-ahead, extending the typed text within half a second', () => {
    const { result } = renderHook(() => useRows({ typeaheadLabel: (row) => row }))
    act(() => { result.current.onKeyDown(key('b', { timeStamp: 1000 })) })
    expect(result.current.highlightedIndex).toBe(1)
    act(() => { result.current.onKeyDown(key('r', { timeStamp: 1200 })) })
    expect(result.current.highlightedIndex).toBe(2)
    act(() => { result.current.onKeyDown(key('g', { timeStamp: 3000 })) })
    expect(result.current.highlightedIndex).toBe(3)
    expect(typeAheadMatch(rows, 3, 'zz')).toBe(3)
  })

  it('reads the arrows for a field outside an open list, and puts the ARIA on a field it does not render', () => {
    expect([verticalArrowStep(key('ArrowUp')), verticalArrowStep(key('ArrowDown')), verticalArrowStep(key('Home'))]).toEqual([-1, 1, 0])
    const field = document.createElement('div')
    applyComboboxFieldAttributes(field, { 'aria-controls': 'list', 'aria-activedescendant': 'list-0' })
    expect(field.getAttribute('aria-activedescendant')).toBe('list-0')
    applyComboboxFieldAttributes(field, null)
    expect(field.hasAttribute('aria-controls')).toBe(false)
    expect(field.hasAttribute('aria-activedescendant')).toBe(false)
  })
})
