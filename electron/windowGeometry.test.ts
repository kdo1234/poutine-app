import { describe, expect, it } from 'vitest'
import { maxSidebarWidth } from '../src/app/appState'
import { applySavedWindowState, cascadedWindowFrame, narrowestPanelWidth, restoredWindowFrame, windowMinimumSize } from './windowGeometry'

const main = { x: 0, y: 25, width: 1440, height: 875 }
const right = { x: 1440, y: 0, width: 1920, height: 1080 }

describe('window geometry (SM11)', () => {
  it('keeps the window minimum wide enough for the widest sidebar plus the narrowest panel', () => {
    expect(windowMinimumSize.width).toBeGreaterThanOrEqual(maxSidebarWidth + narrowestPanelWidth)
  })

  it.each([
    ['keeps a frame whose title bar is on a display', { x: 100, y: 100, width: 800, height: 600 }, { x: 100, y: 100, width: 800, height: 600 }],
    ['keeps a frame hanging off the bottom while its title bar shows', { x: 100, y: 800, width: 800, height: 600 }, { x: 100, y: 800, width: 800, height: 600 }],
    ['clamps a frame whose title bar is above every display', { x: 100, y: -500, width: 800, height: 600 }, { x: 100, y: 25, width: 800, height: 600 }],
    ['clamps a frame left on a removed display onto the nearest one', { x: 4000, y: 200, width: 800, height: 600 }, { x: 2560, y: 200, width: 800, height: 600 }],
    ['shrinks a frame larger than the nearest display', { x: -3000, y: 0, width: 2000, height: 1200 }, { x: 0, y: 25, width: 1440, height: 875 }],
  ])('%s', (_name, saved, expected) => {
    expect(restoredWindowFrame(saved, [main, right])).toEqual(expected)
  })

  it('cascades a new window on the given display and keeps it inside', () => {
    expect(cascadedWindowFrame({ width: 1440, height: 960 }, right, 2)).toEqual({ x: 1504, y: 64, width: 1440, height: 960 })
    expect(cascadedWindowFrame({ width: 1440, height: 960 }, main, 3)).toEqual({ x: 0, y: 25, width: 1440, height: 875 })
  })
})

describe('applySavedWindowState', () => {
  const recorder = () => {
    const calls: string[] = []
    return {
      calls,
      win: {
        setBounds: (b: { x: number, y: number, width: number, height: number }) => calls.push(`bounds ${b.x},${b.y} ${b.width}x${b.height}`),
        maximize: () => calls.push('maximize'),
        setFullScreen: (flag: boolean) => calls.push(`fullScreen ${flag}`),
      },
    }
  }

  it('restores full screen after the bounds', () => {
    const { calls, win } = recorder()
    applySavedWindowState(win, { x: 10, y: 20, width: 900, height: 700, isMaximized: false, isFullScreen: true })
    expect(calls).toEqual(['bounds 10,20 900x700', 'fullScreen true'])
  })

  it('restores a maximized window without full screen', () => {
    const { calls, win } = recorder()
    applySavedWindowState(win, { x: 0, y: 0, width: 800, height: 600, isMaximized: true, isFullScreen: false })
    expect(calls).toEqual(['bounds 0,0 800x600', 'maximize'])
  })

  it('leaves the window alone without a saved state', () => {
    const { calls, win } = recorder()
    applySavedWindowState(win, null)
    expect(calls).toEqual([])
  })
})
