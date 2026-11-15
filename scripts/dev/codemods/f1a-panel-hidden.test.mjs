import { describe, expect, it } from 'vitest'
import { addPanelHidden } from './f1a-panel-hidden.mjs'

describe('f1a-panel-hidden', () => {
  const toml = '[[fields]]\nkey = "a"\ntype = "text"\n\n[[fields]]\nkey = "b"\naiVisible = false\npanelHidden = true\n\n[[fields]]\nkey = "c"\naiVisible = false\n'
  it('adds panelHidden and aiVisible after the key line, keeping an existing aiVisible, and reports a gone key', () => {
    const result = addPanelHidden(toml, ['a', 'b', 'c', 'z'])
    expect(result.added).toEqual(['a', 'c'])
    expect(result.gone).toEqual(['z'])
    expect(result.text).toContain('key = "a"\npanelHidden = true\naiVisible = true\ntype = "text"')
    expect(result.text).toContain('key = "c"\npanelHidden = true\naiVisible = false')
  })
})
