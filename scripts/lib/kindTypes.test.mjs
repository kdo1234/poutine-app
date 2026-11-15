import { describe, expect, it } from 'vitest'
import { renderKindTypes } from './kindTypes.mjs'

const thing = {
  kind: 'thing', storage: 'markdown', bodyField: 'body',
  fields: [
    { key: 'title', type: 'text', required: true },
    { key: 'body', type: 'longtext' },
    { key: 'state', type: 'select', options: ['open', 'done'], typeName: 'ThingState', default: 'open' },
    { key: 'links', type: 'references' },
    { key: 'note', type: 'text', optional: true },
    { key: 'owner', type: 'reference' },
    { key: 'score', type: 'number', default: 0, sortable: true },
  ],
  list: { filters: [{ key: 'state', type: 'enum', options: ['open', 'done'], default: 'open' }, { key: 'owner', type: 'string' }] },
  readModel: {
    filters: [{ key: 'state', type: 'enum', options: ['open', 'done'] }],
    computed: [{ key: 'score', type: 'number', sortable: true, required: true }, { key: 'activity', type: 'string', sortable: true, rowless: true }, { key: 'parent', type: 'ref' }],
  },
}
const other = { kind: 'other', storage: 'toml', fields: [{ key: 'name', type: 'text' }], readModel: {} }
const render = (raw, options) => renderKindTypes(raw, options)
const two = { thing, other }

describe('renderKindTypes', () => {
  it('a select with typeName emits one named union', () => {
    expect(render(two).domain).toContain("export type ThingState = 'open' | 'done'")
    expect(render(two).domain.match(/export type ThingState/gu)).toHaveLength(1)
  })
  it('refuses one typeName with two option lists', () => {
    const clash = { ...other, fields: [{ key: 'state', type: 'select', options: ['a'], typeName: 'ThingState' }] }
    expect(() => render({ thing, other: clash })).toThrow(/ThingState/u)
  })
  it('an optional field is ?, a defaulted one is required', () => {
    expect(render(two).domain).toMatch(/note\?: string/u)
    expect(render(two).domain).toMatch(/owner\?: string/u)
    const chosen = { kind: 'chosen', storage: 'toml', fields: [{ key: 'size', type: 'text', default: 'm' }] }
    expect(render({ chosen }).domain).toMatch(/size: string/u)
  })
  it('a body field never rides on a summary', () => {
    const summary = /interface ThingSummary[\s\S]*?\n\}/u.exec(render(two).domain)[0]
    expect(summary).not.toMatch(/\bbody\b/u)
    expect(summary).toContain('excerpt: string')
  })
  it('references become string[] on a summary', () => {
    expect(/interface ThingSummary[\s\S]*?\n\}/u.exec(render(two).domain)[0]).toMatch(/links: string\[\]/u)
  })
  it('a computed key the summary has is omitted from it', () => {
    expect(render(two).readModel).toContain("Omit<ThingSummary, 'score'>")
  })
  it('imports summaries from the generated kind types, not the hand barrel', () => {
    expect(render(two).readModel).toContain("from '../../domain/kindTypes.generated'")
    expect(render(two).readModel).not.toContain("from '../../domain/types'")
  })
  it('a rowless key is in the sort union only', () => {
    const { readModel } = render(two)
    expect(readModel).not.toMatch(/activity\?:/u)
    expect(readModel).toMatch(/thing: 'createdAt' \| 'updatedAt' \| 'score' \| 'activity'/u)
  })
  it('a [[list.filters]] entry with no default is ?', () => {
    const block = /thing: \{[^}]*owner[^}]*\}/u.exec(render(two).domain.split('ObjectListFiltersByKind')[1])[0]
    expect(block).toMatch(/owner\?: string/u)
    expect(block).toMatch(/state: 'open' \| 'done'/u)
  })
})
