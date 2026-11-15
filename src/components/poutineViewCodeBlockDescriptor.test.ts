import { describe, expect, it } from 'vitest'
import { poutineViewCodeBlockDescriptor } from './poutineViewCodeBlockDescriptor'

describe('poutineViewCodeBlockDescriptor', () => {
  it('matches only the poutine-view language', () => {
    expect(poutineViewCodeBlockDescriptor.match('poutine-view', undefined)).toBe(true)
    expect(poutineViewCodeBlockDescriptor.match('text', undefined)).toBe(false)
    expect(poutineViewCodeBlockDescriptor.match(null, undefined)).toBe(false)
  })
})
