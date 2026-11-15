import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { boundsOnDisplay, chooseWindowDisplay, windowActivationPolicy, type PlacementDisplay } from './windowPlacement'

const builtIn: PlacementDisplay = { id: 1, label: 'Color LCD', workArea: { x: 0, y: 0, width: 1728, height: 1080 } }
const virtual: PlacementDisplay = { id: 2, label: 'Virtual 16:9', workArea: { x: 1728, y: 0, width: 2560, height: 1440 } }

describe('window placement for automated/dev runs', () => {
  it('leaves placement alone when no target is set', () => {
    expect(chooseWindowDisplay(undefined, [builtIn, virtual], 1)).toBeNull()
  })

  it('"secondary" picks a non-primary display, or the primary when it is the only one', () => {
    expect(chooseWindowDisplay('secondary', [builtIn, virtual], 1)).toBe(virtual)
    expect(chooseWindowDisplay('secondary', [builtIn], 1)).toBe(builtIn)
  })

  // Final gate: with an external monitor attached as well (built-in, DELL, Virtual in that
  // order), "secondary" picked the DELL — a physical screen the owner uses — so test
  // windows appeared there, at a size that changed the layout the e2e specs click on.
  it('"secondary" prefers a virtual display over a physical external monitor', () => {
    const dell: PlacementDisplay = { id: 3, label: 'DELL P3421W', workArea: { x: 1728, y: 31, width: 3440, height: 1409 } }
    const virtualAfterDell: PlacementDisplay = { ...virtual, id: 8, workArea: { x: 5168, y: 31, width: 2560, height: 1409 } }
    expect(chooseWindowDisplay('secondary', [builtIn, dell, virtualAfterDell], 1)).toBe(virtualAfterDell)
    expect(chooseWindowDisplay('secondary', [builtIn, dell], 1)).toBe(dell)
  })

  it('matches a display by label', () => {
    expect(chooseWindowDisplay('virtual', [builtIn, virtual], 1)).toBe(virtual)
  })

  it('centres the window inside the chosen display', () => {
    expect(boundsOnDisplay({ width: 1200, height: 800 }, virtual)).toEqual({ x: 2408, y: 320, width: 1200, height: 800 })
  })
})

describe('window activation for automated/dev runs', () => {
  // A one-off "Promote to task" e2e failure found a stray "e" in the checklist item: each test
  // window activated the app and took keyboard focus, so a key the owner typed in another
  // app at that moment landed in the test's editor.
  it('POUTINE_WINDOW_INACTIVE=1 shows windows without activating the app', () => {
    expect(windowActivationPolicy({ POUTINE_WINDOW_INACTIVE: '1' })).toEqual({ showOnCreate: false, activate: false, activationPolicy: 'accessory' })
  })

  it('normal launches show and activate as before', () => {
    expect(windowActivationPolicy({})).toEqual({ showOnCreate: true, activate: true, activationPolicy: 'regular' })
  })

  it('electron/main.ts shows and focuses app windows only through the activation policy', () => {
    const main = readFileSync(join(__dirname, 'main.ts'), 'utf8')
    const createWindow = main.slice(main.indexOf('async function createWindow('), main.indexOf('function loadDevRendererWithRetry('))
    expect(createWindow).toMatch(/new BrowserWindow\(\{\n\s+show: windowActivation\.showOnCreate,/u)
    expect(createWindow).not.toMatch(/\b(win|liveWindow)\.(focus|show)\(\)/u)
    const deliver = main.slice(main.indexOf('function deliverAppCommand('), main.indexOf('function flushPendingAppCommands('))
    expect(deliver).not.toMatch(/\bwin\.(focus|show)\(\)/u)
    // showInactive cannot resign an activation macOS already gave the new process.
    expect(main).toMatch(/app\.setActivationPolicy\(windowActivationPolicy\(\)\.activationPolicy\)/u)
  })
})
