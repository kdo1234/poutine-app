import { describe, expect, it } from 'vitest'
import { addFieldIcons } from './f1a-field-icons.mjs'

describe('f1a-field-icons', () => {
  it('adds an icon after the key line for the named keys only, and not twice', () => {
    const once = addFieldIcons('[[fields]]\nkey = "status"\ntype = "select"\n\n[[fields]]\nkey = "other"\n\n[[fields]]\nkey = "title"\nicon = "title"\n')
    expect(once.added).toEqual(['status'])
    expect(once.text).toContain('key = "status"\nicon = "status"\ntype = "select"')
    expect(once.text).not.toContain('key = "other"\nicon')
    expect(addFieldIcons(once.text).added).toEqual([])
  })
})
