import { act, render, renderHook } from '@testing-library/react'
import { useMemo, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createObjectLinkSearch, type ObjectReferenceSearch } from '../app/objectLinkSearch'
import { ReadModelProvider } from '../app/readModel/ReadModelContext'
import { type ReadModelSourcesTransport } from '../app/readModel/useReadModel'
import { useReadModelView } from '../app/readModel/useReadModelView'
import type { ResolvedObjectReference } from '../domain/objectReferences'
import { objectPickerSizes } from '../domain/objectPickerSizes'
import type { ReadModelRequest } from '../services/readModel/client/types'
import { useComboboxKeys, type ComboboxKeys } from './comboboxKeys'
import { objectPickerWaitMs, useObjectPickerSearch } from './objectPicker'

const ref = (id: string, title: string): ResolvedObjectReference => ({ kind: 'note', id, title, exists: true })
const alpha = ref('note_alpha', 'Alpha')
const beta = ref('note_beta', 'Beta')
const gamma = ref('note_gamma', 'Gamma')

function key(name: string, extra: { isComposing?: boolean } = {}) {
  return { key: name, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...extra }
}

function usePicker(search: ObjectReferenceSearch, query: string | null, onChoose: (item: ResolvedObjectReference) => void, onClose?: () => void) {
  const picked = useObjectPickerSearch(search, query, 'objectLink')
  const keys = useComboboxKeys({ items: picked.results, open: query !== null, search: { query, ...picked }, onChoose, onClose })
  return { picked, keys }
}

describe('object picker owner (R9b)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('asks the search for its named size and runs the first query at once, later ones debounced', () => {
    const search = vi.fn<ObjectReferenceSearch>((query) => (query ? [beta] : [alpha]))
    const { result, rerender } = renderHook(({ query }) => usePicker(search, query, vi.fn()), { initialProps: { query: '' as string | null } })
    expect(result.current.picked.results).toEqual([alpha])
    expect(search).toHaveBeenLastCalledWith('', objectPickerSizes.objectLink, undefined)
    rerender({ query: 'be' })
    expect(result.current.picked).toMatchObject({ results: [alpha], answeredQuery: '', current: false })
    act(() => { vi.advanceTimersByTime(objectPickerWaitMs) })
    expect(result.current.picked).toMatchObject({ results: [beta], answeredQuery: 'be', current: true })
  })

  it('wraps the arrows, chooses the highlighted row on Enter, and leaves IME keys and an unowned Escape alone', () => {
    const onChoose = vi.fn()
    const search = vi.fn<ObjectReferenceSearch>(() => [alpha, beta, gamma])
    const { result } = renderHook(() => usePicker(search, 'a', onChoose))
    act(() => { result.current.keys.onKeyDown(key('ArrowUp')) })
    expect(result.current.keys.highlightedIndex).toBe(2)
    act(() => { result.current.keys.onKeyDown(key('ArrowDown')) })
    expect(result.current.keys.highlightedIndex).toBe(0)
    expect(result.current.keys.onKeyDown(key('Enter', { isComposing: true }))).toBe(false)
    expect(result.current.keys.onKeyDown(key('Escape'))).toBe(false)
    const enter = key('Enter')
    act(() => { result.current.keys.onKeyDown(enter) })
    expect(onChoose).toHaveBeenCalledWith(alpha, enter)
    expect(enter.preventDefault).toHaveBeenCalled()
  })

  it('an Enter before the rows answer the typed query chooses from the answer to that query (B7)', () => {
    const onChoose = vi.fn()
    const search = vi.fn<ObjectReferenceSearch>((query) => (query ? [gamma, beta] : [alpha]))
    const { result, rerender } = renderHook(({ query }) => usePicker(search, query, onChoose), { initialProps: { query: '' as string | null } })
    rerender({ query: 'ga' })
    expect(result.current.picked.results).toEqual([alpha])
    act(() => { result.current.keys.onKeyDown(key('Enter')) })
    expect(onChoose).toHaveBeenCalledTimes(1)
    expect(onChoose).toHaveBeenCalledWith(gamma, null)
  })

  it('a pending Enter waits for a loading answer and then chooses its first row', () => {
    const onChoose = vi.fn()
    let loading = true
    const make = () => Object.assign(vi.fn<ObjectReferenceSearch>(() => (loading ? [] : [beta])), { loading: () => loading })
    const { result, rerender } = renderHook(({ search }) => usePicker(search, 'be', onChoose), { initialProps: { search: make() } })
    expect(result.current.picked.current).toBe(false)
    act(() => { result.current.keys.onKeyDown(key('Enter')) })
    expect(onChoose).not.toHaveBeenCalled()
    // The read-model view's owner re-renders with a new search once the answer lands.
    loading = false
    rerender({ search: make() })
    expect(onChoose).toHaveBeenCalledWith(beta, null)
  })

  it('keeps the last answered rows shown, not current, while the read model answers the new query', () => {
    const answered = vi.fn<ObjectReferenceSearch>(() => [alpha])
    const loadingSearch = Object.assign(vi.fn<ObjectReferenceSearch>(() => []), { loading: () => true })
    const { result, rerender } = renderHook(({ search, query }) => usePicker(search, query, vi.fn()), { initialProps: { search: answered as ObjectReferenceSearch, query: '' } })
    rerender({ search: loadingSearch, query: 'be' })
    act(() => { vi.advanceTimersByTime(objectPickerWaitMs) })
    expect(result.current.picked).toMatchObject({ results: [alpha], answeredQuery: 'be', current: false })
  })
})

// B7 over the real read-model view (READ-7). The caret `[[` picker reads its query from the text a
// frame after each keystroke, so a fast Enter arrives while the picker still holds `toma` for a
// typed `tomat`; the editor brings its query up to date in that keydown and passes the typed query.
// The Enter then waits for the cold answer to `tomat` and chooses from it when it lands.
type PendingRequest = { request: ReadModelRequest; resolve: (value: unknown) => void }
type EditorHandle = { setQuery: (query: string | null) => void; keys: ComboboxKeys }

const searchRow = (id: string, title: string) => ({ kind: 'note', id, title, updatedAt: '2026-10-31T00:00:00Z', path: `${id}.md`, meta: '' })
const macrotask = () => new Promise<void>((resolve) => { setTimeout(resolve, 0) })

function PickerEditor({ search, onChoose, handle }: { search: ObjectReferenceSearch; onChoose: (item: ResolvedObjectReference) => void; handle: { current: EditorHandle | null } }) {
  const [query, setQuery] = useState<string | null>(null)
  const picked = useObjectPickerSearch(search, query, 'objectLink')
  handle.current = { setQuery, keys: useComboboxKeys({ items: picked.results, open: query !== null, search: { query, ...picked }, onChoose }) }
  return null
}

function PickerPanel(props: { onChoose: (item: ResolvedObjectReference) => void; handle: { current: EditorHandle | null } }) {
  const view = useReadModelView()
  const search = useMemo(() => createObjectLinkSearch(view), [view])
  return <PickerEditor search={search} {...props} />
}

describe('object picker over the read-model view (B7, READ-7)', () => {
  it('a fast Enter on a cold query chooses the first row of its answer when the read model answers, with no further keystroke', async () => {
    const pending: PendingRequest[] = []
    const transport: ReadModelSourcesTransport = {
      execute: (request) => new Promise((resolve) => { pending.push({ request, resolve }) }),
      subscribe: () => () => undefined,
      setSources: () => undefined,
    }
    const onChoose = vi.fn()
    const handle: { current: EditorHandle | null } = { current: null }
    render(
      <ReadModelProvider primaryVaultId="vault_picker" transport={transport}>
        <PickerPanel onChoose={onChoose} handle={handle} />
      </ReadModelProvider>,
    )
    act(() => { handle.current?.setQuery('') })
    await act(async () => { await macrotask() })
    await act(async () => { pending.shift()?.resolve([searchRow('note_garden', 'Garden')]); await macrotask() })
    act(() => { handle.current?.setQuery('toma') })
    // The keydown: the editor's query catches up with the text, and the key carries the typed query.
    act(() => {
      handle.current?.setQuery('tomat')
      handle.current?.keys.onKeyDown(key('Enter'), 'tomat')
    })
    await act(async () => { await macrotask() })
    expect(onChoose).not.toHaveBeenCalled()
    const cold = pending.find((entry) => (entry.request.args as { query?: string }).query === 'tomat')
    await act(async () => { cold?.resolve([searchRow('note_tomato', 'Tomato')]); await macrotask() })
    expect(onChoose).toHaveBeenCalledTimes(1)
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ id: 'note_tomato' }), null)
  })
})

describe('object picker exclude id (50b)', () => {
  it('hands the excluded id to the search with every query', () => {
    const search = vi.fn<ObjectReferenceSearch>(() => [])
    renderHook(() => useObjectPickerSearch(search, 'be', 'objectLink', 'note_editing'))
    expect(search).toHaveBeenLastCalledWith('be', objectPickerSizes.objectLink, 'note_editing')
  })
})
