// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { fakeReadModelView } from '../test/readModelTestClient'
import { commandPaletteBrowserHistoryItems, commandPaletteObjectRows, commandPaletteRecentRows } from './commandPaletteSearch'
import { mergeSemanticPaletteItems, type CommandPaletteItem } from './commandPaletteModel'
import { objectPickerSizes } from '../domain/objectPickerSizes'

const rows = [
  { url: 'https://example.com/article', title: 'Example Article', visitedAt: '2026-07-01T00:00:00.000Z' },
  { url: 'https://poutine.dev/', title: '', visitedAt: '2026-07-02T00:00:00.000Z' },
]

describe('commandPaletteBrowserHistoryItems', () => {
  it('maps history rows to a History palette section opening the browser panel', async () => {
    const items = await commandPaletteBrowserHistoryItems(() => Promise.resolve({ ok: true as const, rows }), 'example')
    expect(items).toEqual([
      {
        id: 'history:https://example.com/article',
        title: 'Example Article',
        subtitle: 'https://example.com/article',
        category: 'History',
        source: 'history',
        keywords: ['https://example.com/article'],
        action: { type: 'open-browser', url: 'https://example.com/article' },
      },
      {
        id: 'history:https://poutine.dev/',
        title: 'https://poutine.dev/',
        subtitle: 'https://poutine.dev/',
        category: 'History',
        source: 'history',
        keywords: ['https://poutine.dev/'],
        action: { type: 'open-browser', url: 'https://poutine.dev/' },
      },
    ])
  })

  it('passes the section limit to the search', async () => {
    let seen: { query: string; limit?: number } | null = null
    await commandPaletteBrowserHistoryItems((query, limit) => {
      seen = { query, limit }
      return Promise.resolve({ ok: true as const, rows: [] })
    }, 'example')
    expect(seen).toEqual({ query: 'example', limit: objectPickerSizes.paletteHistory })
  })

  it('returns nothing without a search function, for short queries, and on errors', async () => {
    expect(await commandPaletteBrowserHistoryItems(undefined, 'example')).toEqual([])
    expect(await commandPaletteBrowserHistoryItems(() => Promise.resolve({ ok: true as const, rows }), 'e')).toEqual([])
    expect(await commandPaletteBrowserHistoryItems(() => Promise.resolve({ ok: false as const, reason: 'consent-required' as const }), 'example')).toEqual([])
    expect(await commandPaletteBrowserHistoryItems(() => Promise.reject(new Error('nope')), 'example')).toEqual([])
  })
})

describe('mergeSemanticPaletteItems with history items', () => {
  const baseItems: CommandPaletteItem[] = [
    { id: 'object:task:1', title: 'A task', category: 'Objects', source: 'object', action: { type: 'open-object', kind: 'task', id: 'task_1' } },
    { id: 'command:x', title: 'A command', category: 'Commands', source: 'command', action: { type: 'command', command: 'commandPalette.open' } },
  ]
  const historyItem: CommandPaletteItem = {
    id: 'history:https://example.com/',
    title: 'Example',
    category: 'History',
    source: 'history',
    action: { type: 'open-browser', url: 'https://example.com/' },
  }
  const semanticObject: CommandPaletteItem = {
    id: 'object:note:2',
    title: 'A note',
    category: 'Objects',
    source: 'object',
    action: { type: 'open-object', kind: 'note', id: 'note_2' },
  }

  it('appends history items as a trailing section', () => {
    const merged = mergeSemanticPaletteItems(baseItems, [historyItem])
    expect(merged.map((item) => item.id)).toEqual(['object:task:1', 'command:x', 'history:https://example.com/'])
  })

  it('still merges semantic object items into the object section', () => {
    const merged = mergeSemanticPaletteItems(baseItems, [semanticObject, historyItem])
    expect(merged.map((item) => item.id)).toEqual([
      'object:task:1', 'object:note:2', 'command:x', 'history:https://example.com/',
    ])
  })

  it('dedupes history items already present', () => {
    const merged = mergeSemanticPaletteItems([...baseItems, historyItem], [historyItem])
    expect(merged.filter((item) => item.id === historyItem.id)).toHaveLength(1)
  })
})

describe('command palette object and recent reads (READ-5)', () => {
  it('treats an empty object query as ready and does not read', () => {
    const view = fakeReadModelView({ globalSearchRows: () => { throw new Error('closed') } })
    expect(commandPaletteObjectRows(view, '  ')).toEqual({ rows: [], availability: 'ready' })
  })

  it('reports loading, unavailable, and a successful empty read', () => {
    expect(commandPaletteObjectRows(null, 'plan')).toEqual({ rows: [], availability: 'failed' })
    expect(commandPaletteObjectRows(fakeReadModelView({}), 'plan')).toEqual({ rows: [], availability: 'loading' })
    expect(commandPaletteRecentRows(fakeReadModelView({})).availability).toBe('loading')
    expect(commandPaletteObjectRows(fakeReadModelView({ globalSearchRows: () => { throw new Error('closed') } }), 'plan').availability).toBe('failed')
    expect(commandPaletteRecentRows(null)).toEqual({ rows: [], availability: 'failed' })
    expect(commandPaletteObjectRows(fakeReadModelView({ globalSearchRows: () => [] }), 'plan')).toEqual({ rows: [], availability: 'ready' })
  })
})
