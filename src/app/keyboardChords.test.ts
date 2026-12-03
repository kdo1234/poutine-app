import { describe, expect, it } from 'vitest'
import { appShortcuts } from '../menu/appShortcuts.gen'
import { acceleratorMatchesEvent, chordFor, shortcutHint } from './keyboardMatch'

describe('Control-Command chords off the Mac', () => {
  it('keeps the Mac chord and turns Control+CommandOrControl into Control+Alt elsewhere', () => {
    expect(chordFor('Control+CommandOrControl+S', true)).toBe('Control+CommandOrControl+S')
    expect(chordFor('Control+CommandOrControl+S', false)).toBe('Control+Alt+S')
    expect(chordFor('Control+CommandOrControl+Shift+Right', false)).toBe('Control+Shift+Alt+Right')
    expect(chordFor('CommandOrControl+S', false)).toBe('CommandOrControl+S')
  })

  it('does not take Ctrl+S, which is Save, for Show/Hide Sidebar on Windows', () => {
    const ctrlS = { key: 's', code: 'KeyS', ctrlKey: true }
    expect(acceleratorMatchesEvent('Control+CommandOrControl+S', ctrlS, 'windows')).toBe(false)
    expect(acceleratorMatchesEvent('CommandOrControl+S', ctrlS, 'windows')).toBe(true)
    expect(acceleratorMatchesEvent('Control+CommandOrControl+S', { key: 's', code: 'KeyS', ctrlKey: true, altKey: true }, 'windows')).toBe(true)
    expect(acceleratorMatchesEvent('Control+CommandOrControl+S', { key: 's', code: 'KeyS', ctrlKey: true, metaKey: true }, 'mac')).toBe(true)
    expect(shortcutHint('Control+CommandOrControl+S', 'windows')).toBe('Ctrl+Alt+S')
  })

  it('writes a click chord with Windows names, not Mac glyphs', () => {
    expect(shortcutHint('CommandOrControl+Shift+Click', 'windows')).toBe('Ctrl+Shift+click')
    expect(shortcutHint('Alt+Click', 'windows')).toBe('Alt+click')
    expect(shortcutHint('CommandOrControl+Shift+Click', 'mac')).toBe('⇧⌘-click')
  })

  it('gives no two app shortcuts the same chord on Windows', () => {
    const owners = new Map<string, string>()
    const clashes: string[] = []
    for (const row of appShortcuts) {
      if (row.scope !== 'app') continue
      for (const key of row.keys) {
        const chord = shortcutHint(key, 'windows').toLowerCase()
        const other = owners.get(chord)
        if (other !== undefined && other !== row.id) clashes.push(`${chord}: ${other} and ${row.id}`)
        owners.set(chord, row.id)
      }
    }
    expect(clashes).toEqual([])
  })
})
