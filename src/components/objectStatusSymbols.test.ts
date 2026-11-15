import { describe, expect, it } from 'vitest'
import { objectStatusField, objectStatusNativeSymbol, resolveStatusKey, statusOptionsOf } from './objectStatusSymbols'

describe('objectStatusSymbols', () => {
  it('finds the status field of a kind that has one and none for a kind without', () => {
    expect(objectStatusField('task')?.ui.statusOptions).toBeDefined()
    expect(objectStatusField('person')).toBeUndefined()
    expect(statusOptionsOf('person')).toBeUndefined()
  })

  it('resolves a status case-insensitively and falls back to the first option', () => {
    const options = { open: { icon: 'a' }, done: { icon: 'b' } }
    expect(resolveStatusKey(' DONE ', options)).toBe('done')
    expect(resolveStatusKey('unknown', options)).toBe('open')
    expect(resolveStatusKey('x', {})).toBe('')
  })

  it('gives the status symbol of a task and nothing for a kind without statuses', () => {
    const options = statusOptionsOf('task') ?? {}
    const first = Object.keys(options)[0] ?? ''
    expect(objectStatusNativeSymbol('task', first)).toBe(options[first]?.symbol ?? '')
    expect(objectStatusNativeSymbol('person', 'open')).toBe('')
  })
})
