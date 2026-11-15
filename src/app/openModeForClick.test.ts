import { describe, expect, it } from 'vitest'
import { openActionModes, openModeForClick, paletteRunMode, plainClickOpenMode, type OpenActionId } from './openModeForClick'
import { menuRegistryYaml } from '../menu/menuRegistryYaml.testkit'

describe('openModeForClick (the one click mapping, plan addendum 4)', () => {
  it.each([
    ['plain click', {}, 'new-group'],
    ['Cmd-click', { metaKey: true }, 'same-group-background'],
    ['Ctrl-click off the Mac', { ctrlKey: true }, 'same-group-background'],
    ['middle-click', { button: 1 }, 'same-group-background'],
    ['Cmd+Shift-click', { metaKey: true, shiftKey: true }, 'same-group'],
    ['Opt-click', { altKey: true }, 'replace-current'],
    ['Cmd+Opt-click', { altKey: true, metaKey: true }, 'same-group-background'],
    ['Shift-click', { shiftKey: true }, 'new-group'],
  ] as const)('%s opens %s', (_name, event, mode) => {
    expect(openModeForClick(event)).toBe(mode)
  })

  it('opens a plain click where the Open menu row does', () => {
    expect(plainClickOpenMode).toBe(openActionModes['open.newGroup'])
  })

  it('agrees with the registry: the objectOpen rows are its ids, and each pointer row\'s clicks open its id\'s mode', () => {
    const { menu, surfaceIds } = menuRegistryYaml()
    expect(surfaceIds('objectOpen')).toEqual(Object.keys(openActionModes))
    const pointerRows = Object.entries(menu.shortcuts).filter(([, entry]) => entry.scope === 'pointer')
    // Every placement but the plain click has a modifier-click, shown as its menu row's hint.
    expect(pointerRows.map(([id]) => id).sort()).toEqual(['open.replace', 'open.sameGroup'])
    for (const [id, entry] of pointerRows) {
      for (const accelerator of entry.keys) {
        const parts = accelerator.split('+')
        const event = {
          metaKey: parts.includes('CommandOrControl'),
          shiftKey: parts.includes('Shift'),
          altKey: parts.includes('Alt'),
          button: parts.at(-1) === 'MiddleClick' ? 1 : 0,
        }
        expect(openModeForClick(event), `${id} ${accelerator}`).toBe(openActionModes[id as OpenActionId])
      }
    }
  })
})

describe('paletteRunMode (L2130)', () => {
  it.each([
    ['plain', {}, 'new-group'],
    ['Cmd', { metaKey: true }, 'same-group'],
    ['Cmd+Shift', { metaKey: true, shiftKey: true }, 'same-group'],
    ['Opt', { altKey: true }, 'replace-current'],
  ] as const)('%s maps as the click mapping does, with a background open brought forward', (_name, event, mode) => {
    expect(paletteRunMode(event)).toBe(mode)
  })
})
