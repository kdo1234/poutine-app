import { describe, expect, it } from 'vitest'
import { applyFieldKeys } from './f-form-keys.mjs'

const toml = ['[[fields]]', 'key = "title"', 'label = "Title"', '', '[[fields]]', 'key = "body"', 'panelLabel = "Old"', 'aiVisible = false', ''].join('\n')

describe('f-form-keys', () => {
  it('adds aiVisible with panelHidden', () => {
    const out = applyFieldKeys(toml, { title: { panelHidden: true } })
    expect(out).toContain('key = "title"\npanelHidden = true\naiVisible = true\nlabel')
    expect(applyFieldKeys(toml, { body: { panelHidden: true } })).not.toContain('aiVisible = true')
  })
  it('inserts after the key line', () => {
    expect(applyFieldKeys(toml, { title: { panelLabel: 'T', showError: true } })).toContain('key = "title"\npanelLabel = "T"\nshowError = true\nlabel')
  })
  it('replaces', () => {
    const out = applyFieldKeys(toml, { body: { panelLabel: 'New' } })
    expect(out).toContain('panelLabel = "New"')
    expect(out).not.toContain('"Old"')
  })
  it('null deletes', () => {
    expect(applyFieldKeys(toml, { body: { panelLabel: null } })).toBe(toml.replace('panelLabel = "Old"\n', ''))
  })
  it('an inline table quotes odd keys', () => {
    expect(applyFieldKeys(toml, { title: { optionLabels: { open: 'Open', 'in-progress': 'Doing', 'a b': 'X' } } })).toContain('optionLabels = { open = "Open", in-progress = "Doing", "a b" = "X" }')
  })
  it('reports a gone field', () => {
    const seen = []
    applyFieldKeys(toml, { missing: { panelHidden: true } }, (line) => seen.push(line))
    expect(seen).toEqual(['gone: missing'])
  })
})
